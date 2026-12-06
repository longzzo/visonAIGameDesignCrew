import {DocumentInvites} from "./DocumentInvites";
import battleBalanceTemplate from "../../../templates/unity/Emberkeeper/BattleBalance.json?raw";
import { BATTLE_BALANCE_FILE, BATTLE_TICKS, parseBattleBalance } from "../../shared/steam-design";
import { chartSamples } from "../lib/chart-samples";
import { parseDataCsv, replaceDataCsvCell } from "../../shared/data-csv";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { listReports, saveReportWithReceipt, type ReportVaultReceipt } from "../lib/reports";
import { ArtReportReceipt, openArtReport } from "./ArtReportReceipt";
import { Markdown } from "./Markdown";
// (📈 차트 렌더러는 아래 CsvChart — 외부 라이브러리 없이 SVG로 그린다)
import { useVE } from "../store";
import { listKitFiles, pollKitData, readKitData, saveKitData, kitFileUrl, type KitFile, type KitDataVersion, type KitDataSaveResult } from "../lib/kit";
import { uiAlert, uiConfirm, uiPrompt } from "../lib/dialog";

/**
 * 데이터 탭 — 게임 데이터 파일(JSON/CSV)만 모아 보고 편집한다.
 * 방치형(idle)처럼 데이터 주도 게임의 밸런스·경제·성장 테이블을 코드와 분리해 관리하는 용도.
 * 파일 실체는 개발 착수 킷의 kit/data|balance/… 에 저장된다.
 */
const isData = (p: string) => /\.(json|csv)$/i.test(p);

/* ── 📈 CSV 차트 — 수치가 한눈에 보이게 (외부 라이브러리 없음) ── */

const CHART_COLORS = ["#8b7cf6", "#4dc3a3", "#e6a23c", "#e06c75", "#56b6c2", "#c678dd", "#98c379", "#d19a66"];

// 천 단위 쉼표는 세 자리씩 묶였을 때만 읽고 셀의 원문은 유지한다.
function asNum(raw: string | undefined, allowPercent = true): number | null {
  const text = raw?.trim() ?? "";
  const value = allowPercent && text.endsWith("%") ? text.slice(0, -1).trimEnd() : text;
  if (!/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return null;
  const number = Number(value.replace(/,/g, ""));
  return Number.isFinite(number) ? number : null;
}

interface Series {
  name: string;
  column: number;
  points: { x: number; y: number; row: number; segment: number }[];
}

type ChartRow = { x: number; y: number | null; row: number };

function chartPoints(rows: ChartRow[]): Series["points"] {
  const points: Series["points"] = [];
  let segment = 0;
  for (const { x, y, row } of rows.sort((a, b) => a.x - b.x)) {
    if (y === null) segment++;
    else points.push({ x, y, row, segment });
  }
  return points;
}

/** CSV → 시리즈 추출. 레벨/카테고리 구조(level+category+값)를 감지하면 계열별 곡선, 아니면 숫자 열별 곡선 */
function numericColumns(rows: string[][]) {
  const body = rows.slice(1);
  return (rows[0] ?? []).map((_, col) =>
    body.length > 0 && body.filter(row => asNum(row[col]) !== null).length >= body.length * 0.7);
}

function csvToSeries(rows: string[][], requested: number, originalHeader: string[] | undefined, originalNumeric: boolean[]): { series: Series[]; xLabel: string; metrics?: { col: number; name: string }[]; valueCol?: number } {
  if (rows.length < 2) return { series: [], xLabel: "" };
  const header = rows[0];
  const body = rows.slice(1);
  const numeric = numericColumns(rows).map((current, col) =>
    current || (originalHeader?.[col] === header[col] && originalNumeric[col]));
  const levelCol = header.findIndex((h, c) => numeric[c] && /^(level|lv|레벨|day|일차|n)$/i.test(h.trim()));
  const catCol = header.findIndex(
    (h, c) =>
      !numeric[c] &&
      /category|계열|분류|이름|name|^직업$|^class$/i.test(h.trim()) &&
      new Set(body.map((r) => r[c])).size >= 2 &&
      new Set(body.map((r) => r[c])).size <= 8
  );
  if (levelCol >= 0 && catCol >= 0) {
    const metrics = header.map((title, col) => ({ col, name: title || `${col + 1}열` }))
      .filter(({ col, name }) => col !== levelCol && col !== catCol && !/^id$/i.test(name.trim()) && (numeric[col] || col === requested));
    const valueCol = metrics.find(metric => metric.col === requested)?.col ?? metrics[0]?.col ?? -1;
    if (valueCol >= 0) {
      const byCat = new Map<string, ChartRow[]>();
      for (const [index, r] of body.entries()) {
        const x = asNum(r[levelCol] ?? "");
        const y = asNum(r[valueCol] ?? "");
        if (x === null) continue;
        const k = r[catCol] || "?";
        if (!byCat.has(k)) byCat.set(k, []);
        byCat.get(k)!.push({ x, y, row: index + 1 });
      }
      return {
        series: [...byCat.entries()].map(([name, rows]) => ({ name: `${name} · ${header[valueCol]}`, column: valueCol, points: chartPoints(rows) })).filter(line => line.points.length),
        xLabel: header[levelCol],
        metrics, valueCol,
      };
    }
  }
  const xCol = levelCol >= 0 && header.some((h, i) => i !== levelCol && numeric[i] && !/^id$/i.test(h)) ? levelCol : -1;
  const columns = header.map((h, col) => ({ col, name: h || `${col + 1}열` }))
    .filter(({ col, name }) => col !== xCol && !/^id$/i.test(name.trim()) && (numeric[col] || col === requested));
  const selected = columns.find(metric => metric.col === requested);
  const visible = selected ? [selected] : columns.slice(0, 8);
  const series: Series[] = [];
  visible.forEach(({ col: c, name }) => {
    const points = chartPoints(body.map((r, i) => ({ x: xCol >= 0 ? asNum(r[xCol]) : i + 1, y: asNum(r[c]), row: i + 1 }))
      .filter((p): p is ChartRow => p.x !== null));
    if (points.length) series.push({ name, column: c, points });
  });
  const overview = { col: -1, name: columns.length > 8 ? `앞 8개 수치 함께 보기 (전체 ${columns.length}개)` : "모든 수치 함께 보기" };
  return { series, xLabel: xCol >= 0 ? header[xCol] : "행", metrics: columns.length > 1 ? [overview, ...columns] : undefined, valueCol: selected?.col ?? -1 };
}

function CsvChart({ rows, savedRows, requested, setRequested, openCell, editedCell }: {
  editedCell: {row: number; col: number} | null;
  rows: string[][]; savedRows: string[][]; requested: number; setRequested: (col: number) => void; openCell: (row: number, col: number) => void;
}) {
  const originalNumeric = useMemo(() => numericColumns(savedRows), [savedRows]);
  const { series, xLabel, metrics, valueCol } = useMemo(() => csvToSeries(rows, requested, savedRows[0], originalNumeric), [rows, requested, savedRows, originalNumeric]);
  const metricSelector = metrics && metrics.length > 1 && <label>비교할 수치 <select value={valueCol}
    onChange={event => setRequested(Number(event.target.value))}>
    {metrics.map(metric => <option key={metric.col} value={metric.col}>{metric.name}</option>)}
  </select></label>;
  if (series.length === 0) return <div>{metricSelector}<p className="empty-hint">차트로 표시할 숫자가 없습니다.</p></div>;
  const W = 640;
  const H = 320;
  const PAD = { l: 52, r: 14, t: 16, b: 34 };
  let xMin = Infinity, xMax = -Infinity, yMin = 0, positivePeak = 0;
  for (const line of series) for (const point of line.points) {
    xMin = Math.min(xMin, point.x);
    xMax = Math.max(xMax, point.x);
    yMin = Math.min(yMin, point.y);
    positivePeak = Math.max(positivePeak, point.y);
  }
  const yMax = positivePeak ? Math.min(Number.MAX_VALUE, positivePeak * 1.08) : (yMin === 0 ? 1 : 0);
  function fraction(value: number, min: number, max: number) {
    if (min === max) return 0;
    const span = max - min;
    if (Number.isFinite(span)) return (value - min) / span;
    return (value / 2 - min / 2) / (max / 2 - min / 2);
  }
  const px = (x: number) => PAD.l + fraction(x, xMin, xMax) * (W - PAD.l - PAD.r);
  const py = (y: number) => H - PAD.b - fraction(y, yMin, yMax) * (H - PAD.t - PAD.b);
  const activeSeries = editedCell && series.find(line => line.column === editedCell.col && line.points.some(p => p.row === editedCell.row));
  const activePoint = activeSeries && activeSeries.points.find(p => p.row === editedCell!.row);
  const yTicks = [...new Set([0, 0.25, 0.5, 0.75, 1].map(t => (1 - t) * yMin + t * yMax))];
  const fmt = (n: number) => {
    const magnitude = Math.abs(n);
    if (magnitude >= 1e6 || (magnitude > 0 && magnitude < 0.001)) return n.toExponential(2);
    return magnitude >= 1000 ? `${Number((n / 1000).toPrecision(4))}k` : String(Number(n.toPrecision(4)));
  };
  return (
    <div>
      {metricSelector}
      <p className="dim">점을 누르면 표의 셀로 이동합니다. 키보드로는 Tab으로 곡선을 고르고 좌우 방향키로 점을 이동한 뒤 Enter를 누르세요.</p>
      <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label={metrics && valueCol !== -1 ? `${metrics.find(metric => metric.col === valueCol)?.name} 성장 곡선` : "밸런스 수치 곡선"}>
        {yTicks.map((t, i) => (
          <g key={i}>
            <line x1={PAD.l} x2={W - PAD.r} y1={py(t)} y2={py(t)} className="chart-grid" />
            <text x={PAD.l - 6} y={py(t) + 4} className="chart-tick" textAnchor="end">
              {fmt(t)}
            </text>
          </g>
        ))}
        {series.map((s, si) => {
          const color = CHART_COLORS[si % CHART_COLORS.length];
          const edited = s === activeSeries ? activePoint ?? undefined : undefined;
          const visible = chartSamples(s.points, edited);
          const d = visible.map((p, i) => `${p.segment !== visible[i - 1]?.segment ? "M" : "L"}${px(p.x).toFixed(1)},${py(p.y).toFixed(1)}`).join(" ");
          return (
            <g key={s.name}>
              <path d={d} fill="none" stroke={color} strokeWidth={2.2} pointerEvents="none" />
              {visible.map((p, i) => (
                <circle key={i} cx={px(p.x)} cy={py(p.y)} r={p === edited ? 5 : 3.2} fill={color} role="button"
                  stroke={p === edited ? "currentColor" : undefined}
                  aria-label={`${s.name} · ${xLabel} ${p.x} · 값 ${p.y} · ${p.row}행 편집`}
                  tabIndex={i === 0 ? 0 : -1} onClick={() => openCell(p.row, s.column)}
                  onKeyDown={event => {
                    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openCell(p.row, s.column); }
                    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                      event.preventDefault();
                      const next = event.key === "ArrowRight" ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
                      if (next instanceof SVGCircleElement) next.focus();
                    }
                  }}>
                  <title>{`${s.name} — ${xLabel} ${p.x}: ${p.y}`}</title>
                </circle>
              ))}
              {series.length <= 4 &&
                s.points.length <= 8 &&
                s.points.map((p, i) => (
                  <text key={`t${i}`} x={px(p.x)} y={py(p.y) - 7} className="chart-val" textAnchor="middle" pointerEvents="none">
                    {fmt(p.y)}
                  </text>
                ))}
            </g>
          );
        })}
        <text x={(W + PAD.l - PAD.r) / 2} y={H - 8} className="chart-tick" textAnchor="middle">
          {xLabel}
        </text>
        {activePoint && activeSeries && <circle cx={px(activePoint.x)} cy={py(activePoint.y)} r={5}
          fill="transparent" stroke="currentColor" aria-hidden="true"
          onClick={() => openCell(activePoint.row, activeSeries.column)}>
          <title>{`${activeSeries.name} · ${activePoint.row}행 · ${activePoint.y}`}</title>
        </circle>}
      </svg>
      <div className="chart-legend">
        {series.map((s, si) => (
          <span key={s.name} className="chart-legend-item">
            <i style={{ background: CHART_COLORS[si % CHART_COLORS.length] }} /> {s.name}
          </span>
        ))}
      </div>
    </div>
  );
}

// 십진수 경계에서 타격이 한 번 늘거나 줄지 않도록 두 값을 같은 단위로 맞춘다.
function decimalParts(value: number) {
  const [mantissa, power = "0"] = value.toString().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return { units: BigInt(whole + fraction), exponent: Number(power) - fraction.length };
}

function commonDecimalUnits(left: number, right: number) {
  const a = decimalParts(left), b = decimalParts(right);
  const exponent = Math.min(a.exponent, b.exponent);
  return { exponent, left: a.units * 10n ** BigInt(a.exponent - exponent), right: b.units * 10n ** BigInt(b.exponent - exponent) };
}

function combatResult(cells: string[], damageCol: string, intervalCol: string, targetHp: string, elapsed: string) {
  if (!damageCol || !intervalCol) return "피해·간격 열을 선택하세요";
  const damage = asNum(cells[Number(damageCol)], false);
  const interval = asNum(cells[Number(intervalCol)], false);
  const hp = Number(targetHp);
  if (damage === null || damage < 0) return "타격당 피해에 0 이상의 수를 입력하세요";
  if (interval === null || interval <= 0 || !Number.isFinite(hp) || hp <= 0) return "공격 간격과 체력에 양수를 입력하세요";
  const format = (value: number) => value.toLocaleString("ko-KR", { maximumSignificantDigits: 6 });
  if (damage === 0) {
    const validTime = elapsed.trim() !== "" && Number.isFinite(Number(elapsed)) && Number(elapsed) >= 0;
    return {
      summary: "초당 피해 0 · 이 공격으로 처치 불가", dps: 0, duration: null, hits: null, hp,
      remaining: validTime ? hp : null, nextHit: null,
      detail: validTime ? `${elapsed}초 남은 체력 ${format(hp)} / ${format(hp)}` :
        elapsed.trim() ? "확인 시각에 0 이상의 초를 입력하세요." : "",
    };
  }
  const health = commonDecimalUnits(hp, damage);
  const needed = (health.left + health.right - 1n) / health.right;
  const hits = Number(needed);
  const tick = decimalParts(interval);
  const duration = Number(`${(needed - 1n) * tick.units}e${tick.exponent}`);
  const dps = damage / interval;
  if (!Number.isSafeInteger(hits) || !Number.isFinite(duration) || !Number.isFinite(dps)) return "계산 범위를 벗어났습니다";
  const summary = `초당 피해 ${format(dps)} · ${hits.toLocaleString("ko-KR")}회 적중 · 처치 ${format(duration)}초`;
  const base = { summary, dps, duration, hits, hp, remaining: null as number | null, nextHit: null as number | null, detail: "" };
  if (!elapsed.trim()) return { ...base, nextHit: 0 };
  const seconds = Number(elapsed);
  if (!Number.isFinite(seconds) || seconds < 0) return { ...base, detail: "확인 시각에 0 이상의 초를 입력하세요." };
  const time = commonDecimalUnits(seconds, interval);
  const strikes = time.left / time.right + 1n;
  const remainingUnits = strikes >= needed ? 0n : health.left - strikes * health.right;
  const remaining = Number(`${remainingUnits}e${health.exponent}`);
  let nextHit: number | null = null;
  let progress = "처치 완료";
  if (strikes < needed) {
    const timeOfHit = Number(`${strikes * tick.units}e${tick.exponent}`);
    const next = commonDecimalUnits(timeOfHit, interval);
    if (next.left === strikes * next.right) nextHit = timeOfHit;
    const timing = nextHit === null ? "다음 타격 약 " + format(timeOfHit) : "다음 타격 " + nextHit;
    progress = `${timing}초 · 처치까지 ${(needed - strikes).toLocaleString("ko-KR")}회`;
  }
  return { ...base, detail: `${elapsed}초 남은 체력 ${format(remaining)} / ${format(hp)} · ${progress}`, remaining, nextHit };
}

type CombatResult = string | ReturnType<typeof combatResult>;
function combatChange(before: CombatResult, after: CombatResult) {
  if (typeof before === "string" || typeof after === "string") return "";
  const signed = (value: number) => value.toLocaleString("ko-KR", { signDisplay: "exceptZero", maximumSignificantDigits: 6 });
  const changes = [];
  if (before.dps !== after.dps) changes.push("초당 피해 " + signed(after.dps - before.dps));
  if (before.hits !== null && after.hits !== null && before.hits !== after.hits) changes.push("필요 타격 수 " + signed(after.hits - before.hits) + "회");
  if (before.duration !== null && after.duration !== null && before.duration !== after.duration) changes.push("처치 시간 " + signed(after.duration - before.duration) + "초");
  if ((before.hits === null) !== (after.hits === null)) changes.push(after.hits === null ? "처치 불가로 변경" : "처치 가능으로 변경");
  if (before.remaining !== null && after.remaining !== null && before.remaining !== after.remaining)
    changes.push("남은 체력 " + signed(after.remaining - before.remaining));
  return changes.length ? "시작본 대비 " + changes.join(" · ") : "";
}

function renderCombat(result: CombatResult) {
  return typeof result === "string" ? result : <>{result.summary}{result.detail && <p>{result.detail}</p>}
    {result.remaining !== null && <meter aria-label="예상 남은 체력" min={0} max={result.hp} value={result.remaining} />}</>;
}

function previewRows(csv: string) {
  try { return parseDataCsv(csv); } catch { return []; }
}

const cueReportPrefix = "전투 예고 시간 비교 · ";

function describeCueOrder(pressure: number, vent: number) {
  if (pressure === vent) return "동시 발동";
  const gap = Math.abs(pressure - vent);
  const seconds = (gap / BATTLE_TICKS.perSecond).toLocaleString("ko-KR", { maximumFractionDigits: 3 });
  return `${pressure < vent ? "압력파" : "증기 분출"} 먼저 · ${gap}틱 (${seconds}초) 간격`;
}

function BattleCuePreview({ balance, project, baseline, dirty }: {
  balance: ReturnType<typeof parseBattleBalance>; project: string; baseline: ReturnType<typeof parseBattleBalance>; dirty: boolean;
}) {
  const [receipt, setReceipt] = useState<{ ts: number; vault: ReportVaultReceipt; markdown: string; conditions: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [historyNotice, setHistoryNotice] = useState("");
  async function reportAction(action: () => Promise<void>) {
    setBusy(true); setError(""); setHistoryNotice("");
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "보고서를 열거나 저장하지 못했습니다."); }
    finally { setBusy(false); }
  }
  const [tick, setTick] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!balance) { setPlaying(false); return; }
    if (!playing) return;
    const start = performance.now();
    const timer = window.setInterval(() => {
      const next = Math.min(BATTLE_TICKS.max, Math.floor((performance.now() - start) * BATTLE_TICKS.perSecond / 1000));
      setTick(next);
      if (next === BATTLE_TICKS.max) setPlaying(false);
    }, 32);
    return () => window.clearInterval(timer);
  }, [playing, !!balance]);
  if (!balance) return null;
  const cues = [
    { label: "압력파", end: balance.pressureWindupTicks, before: baseline?.pressureWindupTicks },
    { label: "증기 분출", end: balance.ventWarningTicks, before: baseline?.ventWarningTicks },
  ];
  const cueState = (end: number) => tick >= end ? "발동" : `발동까지 ${end - tick}틱`;
  const order = describeCueOrder(balance.pressureWindupTicks, balance.ventWarningTicks);
  const initialOrder = baseline && describeCueOrder(baseline.pressureWindupTicks, baseline.ventWarningTicks);
  const orderLines = [`발동 순서 · ${order}`];
  if (initialOrder && initialOrder !== order) orderLines.push(`편집 시작 시 · ${initialOrder}`);
  const conditions = `압력파 ${balance.pressureWindupTicks}틱 · 증기 ${balance.ventWarningTicks}틱 · 확인 ${tick}틱`;
  const markdown = ["# 전투 예고 시간 비교", "", BATTLE_BALANCE_FILE + " · " + (dirty ? "저장 전 초안" : "편집 시작본과 동일"),
      `확인 시점 ${tick}틱 · 초당 ${BATTLE_TICKS.perSecond}틱 · 두 예고 동시 시작 기준`, "",
      ...orderLines, "", "| 공격 | 편집 시작값 | 시작값 기준 상태 | 비교한 값 | 편집값 기준 상태 |", "| --- | --- | --- | --- | --- |",
      ...cues.map(({ label, end, before }) => `| ${label} | ${before === undefined ? "미기록" : before + "틱"} | ${before === undefined ? "미기록" : cueState(before)} | ${end}틱 | ${cueState(end)} |`),
      "", "편집기 미리보기에서 계산한 결과입니다."].join("\n");
  const currentSaved = receipt?.markdown === markdown;
  async function savePreview() {
    const saved = await saveReportWithReceipt(project, "pm", cueReportPrefix + conditions, markdown, "report");
    setReceipt({ ...saved, conditions, markdown });
  }
  return <section aria-label="예고 시간 비교">
    <h4>예고 시간 비교</h4>
    <p>두 공격의 예고를 동시에 시작해 발동 시점을 비교합니다.</p>
    <div aria-live="polite">{orderLines.map(line => <p key={line}>{line}</p>)}</div>
    <svg viewBox={`0 0 ${96 + BATTLE_TICKS.max * 2} 82`} role="img" width="100%" fill="currentColor" fontSize="12" className="block w-full max-w-2xl"
      aria-label={`공격 발동 시간축 · 압력파 ${cues[0].end}틱 · 증기 분출 ${cues[1].end}틱 · 확인 시점 ${tick}틱`}>
      {[0, 1, 2, 3].map(second => {
        const x = 78 + 2 * second * BATTLE_TICKS.perSecond;
        return <g key={second}><line x1={x} x2={x} y1="18" y2="72" stroke="currentColor" opacity=".25" />
          <text x={x} y="13" textAnchor="middle" className="fill-current text-xs">{second}초</text></g>;
      })}
      {cues.map(({ label, end, before }, index) => {
        const y = 34 + 28 * index;
        return <g key={label}>
          <text x="2" y={y + 4} className="fill-current text-xs">{label}</text>
          <rect x="78" y={y - 4} width={2 * end} height="8" rx="4" fill={CHART_COLORS[index]} />
          {before !== undefined && before !== end && <circle cx={78 + 2 * before} cy={y} r="6" fill="none" stroke="currentColor" strokeWidth="2" />}
        </g>;
      })}
      <line x1={78 + tick * 2} x2={78 + tick * 2} y1="18" y2="74" strokeDasharray="3 2" strokeWidth="2" stroke="currentColor" />
    </svg>
    <p className="dim">막대 끝은 발동 시점, 점선은 확인 시점입니다.{cues.some(cue => cue.before !== undefined && cue.before !== cue.end) && " 원은 편집 시작값입니다."}</p>
    <label>확인 시점 · {tick}틱
      <input type="range" aria-label="확인 시점" min={0} max={BATTLE_TICKS.max} value={tick}
        onChange={event => { setPlaying(false); setTick(Number(event.target.value)); }} />
    </label>
    <button type="button" className="btn small" onClick={() => {
      if (!playing) setTick(0);
      setPlaying(!playing);
    }}>{playing ? "예고 재생 정지" : "처음부터 예고 재생"}</button>
    {cues.map(({ label, end, before }) => {
      const changed = before !== undefined && before !== end;
      return <div key={label} role="group" aria-label={label + " 발동 비교"}>
        {changed && <p>{label} 편집 시작값 {before}틱 · {cueState(before)}{" "}
          <progress aria-label={label + " 편집 시작값 예고 진행"} max={before} value={Math.min(tick, before)} />
        </p>}
        <p>{changed && `편집값 ${end}틱 · `}{label} · {cueState(end)}{" "}
          <progress aria-label={label + " 예고 진행"} max={end} value={Math.min(tick, end)} />
          {" "}<button type="button" className="btn tiny" aria-label={label + " 발동 시점으로 이동"}
            onClick={() => { setPlaying(false); setTick(end); }}>발동 시점 보기</button>
        </p>
      </div>;
    })}
    <button type="button" className="btn small" disabled={busy || playing || currentSaved} onClick={() => void reportAction(savePreview)}>
      {currentSaved ? "현재 비교 조건 저장됨" : "현재 시점 비교를 보고서함에 저장"}
    </button>
    <button type="button" className="btn small" disabled={busy} onClick={() => void reportAction(async () => {
      const reports = await listReports(project);
      const latest = reports.filter(r => r.agent === "pm" && r.title.startsWith(cueReportPrefix)).sort((a, b) => b.ts - a.ts)[0];
      if (latest) await openArtReport(project, latest.ts);
      else setHistoryNotice("이 프로젝트에는 저장한 전투 예고 비교 보고서가 없습니다.");
    })}>최근 전투 예고 보고서 열기</button>
    {historyNotice && <p role="status">{historyNotice}</p>}
    {error && <p role="alert">{error}</p>}
    {receipt && <><p>최근 저장한 조건 · {receipt.conditions}</p>
      <ArtReportReceipt project={project} receipt={receipt} busy={busy} run={reportAction} label={currentSaved ? "전투 예고 비교" : "이전 조건의 전투 예고 비교"} /></>}
  </section>;
}

const cueFields = { pressureWindupTicks: "압력파 예고", ventWarningTicks: "증기 분출 예고" } as const;
const replayFolders = new Map<string,string>();
function UnityBalanceTransfer({project, version}: {project: string; version: string}) {
  const [workdir, setWorkdir] = useState(replayFolders.get(project) ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [target, setTarget] = useState("");
  const [undo,setUndo]=useState<{version:string;pressure:number;vent:number}>();
  const replay = (window as Window & {veDesktop?:{openReplay?:()=>Promise<string|null>}}).veDesktop?.openReplay;
  async function openReplay() {
    setBusy(true); setTarget(""); setUndo(undefined); setMessage("비교용 게임 확인 중…");
    try {
      const folder = await replay?.();
      if (!folder) { setMessage("폴더 선택을 취소했습니다."); return; }
      setWorkdir(folder);
      replayFolders.set(project, folder);
      await transfer(false, false, folder);
    } catch { setMessage("비교 창을 열지 못했습니다. 팀에서 제공한 비교용 샌드박스가 있는지 확인해 주세요."); }
    finally { setBusy(false); }
  }
  async function transfer(apply: boolean, restore=false, folder=workdir) {
    setBusy(true); setTarget(""); setMessage(""); setUndo(undefined);
    try {
      const response = await fetch("/api/kit/unity-balance?" + new URLSearchParams({project}), {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({action: restore ? "undo" : apply ? "apply" : "preview", workdir:folder, sourceVersion: version, targetVersion: target, undoVersion:undo?.version}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (restore) { setMessage("Unity 파일을 원복했습니다. 앱 저장본은 유지됩니다. · "+result.workdir); return; }
      setUndo(result.undo);
      if (apply || result.targetVersion === version) setMessage("Unity 파일과 앱 저장본이 일치합니다. · " + result.workdir);
      else {
        setMessage(`${result.workdir} · 압력파 ${result.before.pressureWindupTicks} → ${result.after.pressureWindupTicks}틱 · 증기 ${result.before.ventWarningTicks} → ${result.after.ventWarningTicks}틱`);
        setTarget(result.targetVersion);
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unity 파일 확인 실패"); }
    finally { setBusy(false); }
  }
  return <details><summary>저장한 전투 수치를 Unity에 적용</summary>
    {replay && <div>
      <button type="button" className="btn small" disabled={busy} onClick={()=>void openReplay()}>공격 예고 비교 창 열기</button>
      <p>팀의 비교용 샌드박스를 선택하고 저장본과 비교합니다. 게임 창을 일시 정지한 뒤 아래에서 적용하면 같은 순간의 변화를 볼 수 있습니다.</p>
    </div>}
    <label>Unity 프로젝트 폴더<input className="onb-key" value={workdir} disabled={busy} onChange={event => {
      replayFolders.delete(project);
      setWorkdir(event.target.value); setTarget(""); setMessage(""); setUndo(undefined);
    }} /></label>
    <button type="button" className="btn small" disabled={busy || !workdir.trim()} onClick={() => void transfer(false)}>Unity 파일과 비교</button>
    {message && <p role="status">{message}</p>}
    {target && <button type="button" className="btn small" disabled={busy} onClick={() => void transfer(true)}>비교한 Unity 파일에 적용</button>}
    <p>적용 직전의 Unity 파일 한 개를 이 프로젝트에 보관합니다. 앱을 다시 열어도 같은 폴더에서 비교하면 원복할 수 있습니다. 앱과 Unity 파일이 적용본과 일치해야 합니다.</p>
    {undo && <button type="button" className="btn small" disabled={busy} onClick={()=>void transfer(false,true)}>
      Unity만 원복 · 압력파 {undo.pressure}틱 · 증기 {undo.vent}틱
    </button>}
  </details>;
}
function NumericConflictPreview({entry, choice}: {
  entry: {base: string; saved: string; mine: string}; choice?: "saved" | "mine";
}) {
  const values: number[] = [];
  for (const raw of [entry.base, entry.saved, entry.mine]) {
    try {
      const value: unknown = JSON.parse(raw);
      if (typeof value !== "number" && !(typeof value === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value))) return null;
      if (!Number.isFinite(Number(value))) return null;
      values.push(Number(value));
    } catch { return null; }
  }
  const min = Math.min(0, ...values), max = Math.max(0, ...values);
  if (min === max || !Number.isFinite(max - min)) return null;
  const labels = ["편집 시작", "동료 저장", "내 편집"];
  return <div aria-label="충돌 수치 비교">
    {values.map((value, index) => <div key={labels[index]}>{labels[index]}{" "}
      <meter min={min} max={max} value={value} aria-label={labels[index]} /> {value}</div>)}
    {choice && <p role="status">저장할 값 · {values[choice === "saved" ? 1 : 2]}</p>}
  </div>;
}

function conflictFieldTitle(file: string, field: string) {
  if (file === BATTLE_BALANCE_FILE && Object.prototype.hasOwnProperty.call(cueFields, field)) {
    return cueFields[field as keyof typeof cueFields] + " (틱)";
  }
  return field;
}

function BattleTimingEditor({ project, content, baseline, disabled, update }: { project: string; content: string; baseline?: string; disabled: boolean; update: (value: string) => void }) {
  const balance = parseBattleBalance(content);
  let draft: Record<string, unknown> | null = balance;
  if (!draft) {
    try { draft = JSON.parse(content.replace(/^\uFEFF/, "")); } catch { /* 원본 편집에서 복구 */ }
  }
  if (draft?.schema !== 1 || !("pressureWindupTicks" in draft) || !("ventWarningTicks" in draft)) {
    return <p>압력파와 증기 예고는 36~180틱의 정수입니다. 아래 JSON에서 형식과 값을 확인하세요.</p>;
  }
  // 추가 속성이 있는 파일은 원본 편집으로 보존한다.
  if (Object.keys(draft).some(key => key !== "schema" && !Object.keys(cueFields).includes(key))) return null;
  const saved = baseline ? parseBattleBalance(baseline) : null;
  const change = (key: keyof typeof cueFields, ticks: number | string) => update(JSON.stringify({ ...draft, [key]: ticks }, null, 2) + "\n");
  return <fieldset className="knowledge-form" disabled={disabled}>
    <legend>잔불지기 전투 예고 시간</legend>
    {(["pressureWindupTicks", "ventWarningTicks"] as const).map(key => {
      const ticks = draft[key];
      const valid = typeof ticks === "number" && Number.isInteger(ticks) && ticks >= BATTLE_TICKS.min && ticks <= BATTLE_TICKS.max;
      const delta = saved && valid ? ticks - saved[key] : 0;
      return <div key={key}>
        <label>{cueFields[key]} (틱)
          <input type="text" inputMode="numeric" aria-label={cueFields[key] + " 틱 직접 입력"} aria-invalid={!valid}
            value={typeof ticks === "number" || typeof ticks === "string" ? ticks : ""}
            onChange={event => {
              const text = event.target.value;
              const value = Number(text);
              change(key, /^\d+$/.test(text) && Number.isSafeInteger(value) ? value : text);
            }} />
        </label>
        {valid ? <label>{ticks}틱 ({(ticks / BATTLE_TICKS.perSecond).toLocaleString("ko-KR", {maximumFractionDigits: 3})}초)
          <input type="range" aria-label={cueFields[key]} min={BATTLE_TICKS.min} max={BATTLE_TICKS.max} step={1} value={ticks}
            onChange={event => change(key, Number(event.target.value))} /></label>
          : <p>36~180 사이의 정수를 입력하세요.</p>}
        {saved && (!valid || delta !== 0) && <p>{valid
          ? `편집 시작본 ${saved[key]}틱보다 ${Math.abs(delta)}틱 ${delta > 0 ? "늦게" : "빨리"} 발동`
          : `편집 시작값 ${saved[key]}틱`}
          {" "}<button type="button" className="btn small" aria-label={cueFields[key] + " 편집 시작값으로 복원"}
            onClick={() => change(key, saved[key])}>이 값 되돌리기</button>
        </p>}
      </div>;
    })}
    <BattleCuePreview key={project} project={project} baseline={saved} dirty={content !== baseline} balance={balance} />
  </fieldset>;
}

type BalanceGridProps = {
  content: string; baseline?: string; disabled: boolean; update: (value: string) => void; project: string; file: string;
};

function BalanceGrid(props: BalanceGridProps) {
  const rows = useMemo(() => previewRows(props.content), [props.content]);
  if (!rows.length) return <p>원본 편집에서 CSV 형식을 확인하세요.</p>;
  const header = JSON.stringify(rows[0]);
  return <BalanceTable key={JSON.stringify([props.project, props.file, header])} {...props} rows={rows} header={header} />;
}

function BalanceTable({ content, baseline, disabled, update, project, file, rows, header }: BalanceGridProps & { rows: string[][]; header: string }) {
  const preferenceKey = "ve-combat-preview:" + JSON.stringify([project, file]);
  const [initial] = useState(() => {
    const defaults = { combat: false, damageCol: "", intervalCol: "", targetHp: "100", elapsed: "", chartCol: -1 };
    try {
      const value = JSON.parse(localStorage.getItem(preferenceKey) || "null");
      if (value?.header !== header) return defaults;
      const column = (col: unknown) => typeof col === "string" && rows[0].some((_, i) => String(i) === col) ? col : "";
      const damageCol = column(value.damageCol);
      return { chartCol: Number.isInteger(value.chartCol) && value.chartCol >= 0 && value.chartCol < rows[0].length ? Number(value.chartCol) : -1,
        combat: value.combat === true, damageCol, intervalCol: value.intervalCol === damageCol ? "" : column(value.intervalCol),
        targetHp: typeof value.targetHp === "string" ? value.targetHp : "100", elapsed: typeof value.elapsed === "string" ? value.elapsed : "" };
    } catch { return defaults; }
  });
  const savedRows = useMemo(() => baseline === undefined ? [] : previewRows(baseline), [baseline]);
  const [compare, setCompare] = useState(false);
  const [page, setPage] = useState(0);
  const [editedCell, setEditedCell] = useState<{row: number; col: number} | null>(null);
  const table = useRef<HTMLTableElement>(null);
  function openCell(row: number, col: number) {
    flushSync(() => setPage(Math.floor((row - 1) / 20)));
    const input = table.current?.querySelector<HTMLInputElement>(`input[data-cell="${row}-${col}"]`);
    input?.focus();
    input?.select();
  }
  const [combat, setCombat] = useState(initial.combat);
  const [chartCol, setChartCol] = useState(initial.chartCol);
  const [damageCol, setDamageCol] = useState(initial.damageCol);
  const [intervalCol, setIntervalCol] = useState(initial.intervalCol);
  const [elapsed, setElapsed] = useState(initial.elapsed);
  const [targetHp, setTargetHp] = useState(initial.targetHp);
  const [playing, setPlaying] = useState(false);
  const savedElapsed = useRef(initial.elapsed);
  const preferenceElapsed = playing ? savedElapsed.current : elapsed;
  useEffect(() => {
    savedElapsed.current = preferenceElapsed;
    try { localStorage.setItem(preferenceKey, JSON.stringify({ header, combat, damageCol, intervalCol, targetHp, elapsed: preferenceElapsed, chartCol })); }
    catch { /* 저장 공간이 없어도 현재 미리보기는 계속 사용할 수 있다. */ }
  }, [preferenceKey, header, combat, damageCol, intervalCol, targetHp, preferenceElapsed, chartCol]);
  useEffect(() => {
    if (!playing) return;
    const startTime = performance.now();
    const timer = window.setInterval(() => {
      const seconds = Math.min(10, Math.floor((performance.now() - startTime) / 100) / 10);
      setElapsed(String(seconds));
      if (seconds === 10) setPlaying(false);
    }, 100);
    return () => window.clearInterval(timer);
  }, [playing]);
  const count = Math.max(0, rows.length - 1);
  const last = Math.max(0, Math.ceil(count / 20) - 1);
  const start = Math.min(page, last) * 20 + 1;
  const peaks = useMemo(() => {
    const maxima: number[] = [];
    for (const [index, row] of rows.slice(1).entries()) row.forEach((cell, col) => {
      const saved = savedRows[0]?.[col] === rows[0][col] ? asNum(savedRows[index + 1]?.[col]) : null;
      maxima[col] = Math.max(maxima[col] || 0, Math.abs(asNum(cell) ?? 0), Math.abs(saved ?? 0));
    });
    return maxima;
  }, [rows, savedRows]);
  const change = (row: number, col: number, value: string) => {
    setEditedCell({row, col});
    update(replaceDataCsvCell(content, row, col, value));
  };
  const [receipt, setReceipt] = useState<{ ts: number; vault: ReportVaultReceipt; markdown: string } | null>(null);
  const [historyNotice, setHistoryNotice] = useState("");
  const reportTitle = "전투 밸런스 검토 · " + file;
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState("");
  const evaluate = (cells: string[]) => combatResult(cells, damageCol, intervalCol, targetHp, elapsed);
  const previous = (row: number): CombatResult => {
    if (!savedRows.length) return "비교할 시작본을 읽을 수 없습니다";
    if (!savedRows[row]) return "시작본에 없는 행";
    if ([damageCol, intervalCol].some(col => rows[0][Number(col)] !== savedRows[0][Number(col)])) return "시작본의 열 구성이 다릅니다";
    return evaluate(savedRows[row]);
  };
  async function reportAction(action: () => Promise<void>) {
    setReportBusy(true);
    setHistoryNotice("");
    setReportError("");
    try { await action(); }
    catch (error) { setReportError(error instanceof Error ? error.message : "보고서 처리 실패"); }
    finally { setReportBusy(false); }
  }
  function previewMarkdown() {
    const text = (result: CombatResult) => typeof result === "string" ? result : [result.summary, result.detail].filter(Boolean).join(" · ");
    const clean = (value: string) => value.replace(/[\r\n]+/g, " ");
    const lines = [
      "# 전투 밸런스 검토", "", "    파일 · " + clean(file),
      "    CSV 상태 · " + (content === baseline ? "저장된 수치" : "저장 전 편집 수치"),
      `    피해 열 · ${clean(rows[0][Number(damageCol)])} (${Number(damageCol) + 1}열) / 간격 열 · ${clean(rows[0][Number(intervalCol)])} (${Number(intervalCol) + 1}열)`,
      `    대상 체력 · ${targetHp} / 확인 시각 · ${elapsed ? elapsed + "초" : "미지정"}`,
      "", "첫 타격은 0초에 적중합니다. 방어·치명타·빗나감은 계산에서 제외합니다.",
      ...(compare ? ["편집 시작본과 현재 CSV의 같은 행 번호를 비교했습니다."] : []),
      "", `## 전체 ${count}행 중 ${start}~${Math.min(start + 19, count)}행`, "",
    ];
    rows.slice(start, start + 20).forEach((cells, index) => {
      lines.push(`    ${start + index}행 · 피해 ${clean(cells[Number(damageCol)] ?? "")} · 간격 ${clean(cells[Number(intervalCol)] ?? "")}초`);
      rows[0].forEach((title, col) => {
        if (String(col) !== damageCol && String(col) !== intervalCol && cells[col]?.trim()) {
          lines.push("    " + clean(title || (col + 1) + "열") + " · " + clean(cells[col]));
        }
      });
      const current = evaluate(cells);
      const before = compare ? previous(start + index) : undefined;
      if (before !== undefined) {
        const old = savedRows[start + index];
        if (old && [damageCol, intervalCol].every(col => rows[0][Number(col)] === savedRows[0][Number(col)])) {
          lines.push(`    시작본 입력 · 피해 ${clean(old[Number(damageCol)] ?? "")} · 간격 ${clean(old[Number(intervalCol)] ?? "")}초`);
          savedRows[0].forEach((title, col) => {
            if (String(col) !== damageCol && String(col) !== intervalCol && old[col] !== cells[col]) {
              lines.push("    시작본 " + clean(title || (col + 1) + "열") + " · " + (clean(old[col] ?? "") || "(빈칸)"));
            }
          });
        }
        lines.push("    편집 시작본 · " + text(before));
      }
      lines.push("    현재 결과 · " + text(current));
      const delta = before !== undefined && combatChange(before, current);
      if (delta) lines.push("    " + delta);
      lines.push("");
    });
    return lines.join("\n");
  }
  async function savePreview() {
    const markdown = previewMarkdown();
    const saved = await saveReportWithReceipt(project, "pm", reportTitle, markdown, "report");
    setReceipt({ ...saved, markdown });
  }
  return <section aria-label="실시간 밸런스 표">
    <label><input type="checkbox" checked={combat} onChange={event => { setCombat(event.target.checked); setPlaying(false); }} />전투 수치 미리보기</label>
    {(!combat || !receipt) && <button type="button" className="btn tiny" disabled={reportBusy}
      onClick={() => void reportAction(async () => {
        const reports = await listReports(project);
        const latest = reports.filter(r => r.agent === "pm" && r.title === reportTitle).sort((a, b) => b.ts - a.ts)[0];
        if (latest) await openArtReport(project, latest.ts);
        else setHistoryNotice("이 파일에 저장된 전투 밸런스 검토 보고서가 없습니다.");
      })}>이 파일의 최근 검토 보고서 열기</button>}
    {historyNotice && <p role="status">{historyNotice}</p>}
    {reportError && <p role="alert">{reportError}</p>}
    {combat && <fieldset className="knowledge-form">
      <legend>같은 대상에게 반복 공격</legend>
      <label>타격당 피해 열<select value={damageCol} onChange={event => setDamageCol(event.target.value)}>
        <option value="">열 선택</option>{rows[0].map((title, i) => <option key={i} value={i} disabled={intervalCol === String(i)}>{title}</option>)}</select></label>
      <label>공격 간격(초) 열<select value={intervalCol} onChange={event => setIntervalCol(event.target.value)}>
        <option value="">열 선택</option>{rows[0].map((title, i) => <option key={i} value={i} disabled={damageCol === String(i)}>{title}</option>)}</select></label>
      <label>대상 체력<input type="number" min="0" step="any" value={targetHp} onChange={event => setTargetHp(event.target.value)} /></label>
      <label>체력을 확인할 시각(초)<input type="number" min="0" step="any" placeholder="선택" value={elapsed} onChange={event => { setPlaying(false); setElapsed(event.target.value); }} /></label>
      <label>첫 10초 타임라인<input type="range" min="0" max="10" step="0.1"
        value={Math.max(0, Math.min(10, Number(elapsed) || 0))}
        aria-valuetext={elapsed === "" ? "확인 시각 미지정" : Number(elapsed) > 10 ? "10초 이후 · 직접 입력한 시각 " + elapsed + "초" : elapsed + "초"}
        onChange={event => { setPlaying(false); setElapsed(event.target.value); }}
        onPointerDown={() => setPlaying(false)}
        onPointerUp={event => setElapsed(event.currentTarget.value)} /></label>
      <button type="button" className="btn tiny" disabled={!playing && (!damageCol || !intervalCol || !(Number(targetHp) > 0))}
        onClick={() => { if (!playing) setElapsed("0"); setPlaying(!playing); }}>
        {playing ? "현재 시각에 멈추기" : "전투 첫 10초 재생"}
      </button>
      <label><input type="checkbox" checked={compare} disabled={baseline === undefined}
        onChange={event => setCompare(event.target.checked)} />편집 시작본과 같은 행 번호로 비교</label>
      <button type="button" className="btn tiny" disabled={disabled || playing || reportBusy || !count || !damageCol || !intervalCol}
        onClick={() => void reportAction(savePreview)}>현재 페이지 검토 보고서 저장</button>
      {receipt && <>
        <p>{damageCol && intervalCol && receipt.markdown === previewMarkdown()
          ? "현재 화면의 검토 내용이 최근 보고서와 일치합니다."
          : "현재 화면과 최근 보고서의 검토 내용이 다릅니다. 변경된 결과를 남기려면 다시 저장하세요."}</p>
        <ArtReportReceipt project={project} receipt={receipt} busy={reportBusy} run={reportAction} label="최근 밸런스 검토" />
      </>}
      <p>첫 타격은 0초에 적중하며 방어·치명타·빗나감은 제외합니다. 각 행의 피해나 간격을 편집하면 결과가 즉시 바뀝니다.</p>
    </fieldset>}
    <table ref={table} className="w-full text-left"><caption>밸런스 수치 · 막대는 열 안에서의 절댓값 비율</caption>
      <thead><tr><th scope="col">행</th>{rows[0].map((title, col) => <th scope="col" key={col}>{title}</th>)}{combat && compare && <th scope="col">편집 시작본 결과</th>}
        {combat && <th scope="col">{compare ? "현재 편집 결과" : "예상 전투 결과"}</th>}</tr></thead>
      <tbody>{rows.slice(start, start + 20).map((cells, index) => {
        const current = combat ? evaluate(cells) : undefined;
        const before = combat && compare ? previous(start + index) : undefined;
        const delta = before !== undefined && current !== undefined && combatChange(before, current);
        return <tr key={start + index}>
        <th scope="row">{start + index}</th>{Array.from({ length: Math.max(rows[0].length, cells.length) }, (_, col) => {
          const cell = cells[col] ?? "";
          const value = asNum(cell);
          const row = start + index;
          const original = savedRows[0]?.[col] === rows[0][col] ? savedRows[row]?.[col] : undefined;
          const before = asNum(original);
          const sameUnit = original?.trimEnd().endsWith("%") === cell.trimEnd().endsWith("%");
          const delta = before !== null && value !== null && sameUnit ? value - before : NaN;
          return <td key={col}><input data-cell={`${start + index}-${col}`} aria-label={`${start + index}행 ${rows[0][col] || col + 1}`} size={10}
            disabled={disabled} value={cell} onChange={event => change(start + index, col, event.target.value)} />
            {value !== null && <meter aria-label="열 내 상대 크기" min={0} max={peaks[col] || 1} value={Math.abs(value)} />}
            {original !== undefined && original !== cell && <div>
              <small>같은 위치의 편집 시작값 · {original || "(빈칸)"}</small>
              {before !== null && (value !== before || !sameUnit) &&
                <meter aria-label="편집 시작값의 열 내 상대 크기" min={0} max={peaks[col] || 1} value={Math.abs(before)} />}
              {before !== null && value === null &&
                <small>{cell.trim() ? "숫자로 읽을 수 없어 그래프에서 제외됩니다." : "빈칸은 그래프에서 제외됩니다."}</small>}
              {before !== null && value !== null && !sameUnit &&
                <small>시작값과 단위가 달라 변화량을 계산할 수 없습니다.</small>}
              {Number.isFinite(delta) && value !== before &&
                <small>변화량 {delta > 0 ? "+" : ""}{Number(delta.toPrecision(8))}{cell.trimEnd().endsWith("%") ? "%p" : ""}</small>}
              <button type="button" className="btn tiny" disabled={disabled}
                aria-label={`${row}행 ${rows[0][col] || col + 1} 시작값으로 되돌리기`}
                onClick={() => { change(row, col, original); openCell(row, col); }}>이 셀 되돌리기</button>
            </div>}</td>;
        })}{before !== undefined && <td>{renderCombat(before)}</td>}
          {current !== undefined && <td>{renderCombat(current)}{delta && <p>{delta}</p>}
            {typeof current !== "string" && current.nextHit !== null && <button type="button" className="btn tiny"
              aria-label={`${start + index}행 ${current.nextHit === 0 ? "첫" : "다음"} 타격 시각으로 이동`}
              onClick={() => { setPlaying(false); setElapsed(String(current.nextHit)); }}>
              {current.nextHit === 0 ? "첫 타격 보기" : "다음 타격 보기"}
            </button>}
          </td>}</tr>; })}</tbody>
    </table>
    <button className="btn tiny" disabled={disabled} onClick={() => {
      const ending = content.includes("\r\n") ? "\r\n" : content.includes("\r") ? "\r" : "\n";
      const separator = /[\r\n]$/.test(content) ? "" : ending;
      update(content + separator + rows[0].map(() => '""').join(",") + ending);
      setPage(Math.floor(count / 20));
    }}>행 추가</button>
    {last > 0 && <nav aria-label="밸런스 표 페이지"><button disabled={start === 1} onClick={() => setPage(Math.min(page, last) - 1)}>이전</button>
      {Math.min(page, last) + 1} / {last + 1}
      <button disabled={page >= last} onClick={() => setPage(page + 1)}>다음</button></nav>}
    <CsvChart rows={rows} savedRows={savedRows} requested={chartCol} setRequested={setChartCol} openCell={openCell} editedCell={editedCell} />
  </section>;
}

/** 파일명으로 용도를 추정해 짧은 설명을 붙인다 (방치형 등 데이터 주도 게임 이해용) */
function describeFile(path: string): string {
  const n = path.toLowerCase();
  if (/stat|스탯/.test(n)) return "캐릭터·유닛의 기본 능력치 테이블 (HP·공격력 등)";
  if (/growth|curve|성장|곡선/.test(n)) return "레벨·시간에 따른 성장/증가 곡선 — 방치형 수익 곡선의 핵심";
  if (/boss|difficult|난이도/.test(n)) return "구간별 난이도·보스 스펙 테이블";
  if (/econom|cost|price|gold|경제|비용|가격/.test(n)) return "재화·비용·가격 등 경제 상수 (인플레이션 관리)";
  if (/upgrade|skill|업그레이드|스킬/.test(n)) return "업그레이드·스킬 트리 데이터 (효과·비용·해금 조건)";
  if (/enem|monster|적|몬스터/.test(n)) return "적/몬스터 정의 (스탯·드랍·출현)";
  if (/item|드랍|아이템/.test(n)) return "아이템·드랍 테이블";
  if (/decay|risk|리스크/.test(n)) return "감쇠·리스크 시나리오 (밸런스 검증용)";
  if (/asset|manifest|에셋/.test(n)) return "필요 에셋 목록 (씬별·우선순위·SD프롬프트)";
  if (/reward|보상/.test(n)) return "보상·드랍률 테이블";
  return path.endsWith(".json") ? "JSON 데이터 파일 — 배열/객체 구조" : "CSV 테이블 — 첫 행이 헤더";
}

type ConflictedEdit = Extract<KitDataSaveResult, { ok: false }>;

function MergedBattlePreview({ conflict, choices, project, baseline }: {
  conflict: ConflictedEdit; choices: Record<string, "mine" | "saved">; project: string; baseline: string;
}) {
  const recheck = conflict.conflicts.find(entry=>entry.key==="recheck");
  if (!conflict.battlePreview && !recheck) return null;
  const merged = JSON.parse(conflict.battlePreview ?? "{}");
  if (!recheck) for (const entry of conflict.conflicts) {
    if (choices[entry.key] === "mine") merged[entry.path] = Number(entry.mine);
  }
  const balance = parseBattleBalance(recheck ? recheck[choices.recheck ?? "saved"] : JSON.stringify(merged));
  const missing = conflict.conflicts.filter(entry => !choices[entry.key]).length;
  return <section aria-label="공동 편집 결과 미리보기">
    <h4>저장 전 · 동료 변경과 합친 전투 시간축</h4>
    <p role="status">{missing ? `미선택 ${missing}개는 서버 값으로 표시합니다.` : "선택한 값을 표시합니다."}
      {balance && ` · ${cueFields.pressureWindupTicks} ${balance.pressureWindupTicks}틱 · ${cueFields.ventWarningTicks} ${balance.ventWarningTicks}틱`}</p>
    {balance ? <BattleCuePreview project={project} baseline={parseBattleBalance(baseline)} dirty balance={balance} />
      : <p>합친 수치가 허용 범위를 벗어났습니다. 값을 다시 확인하세요.</p>}
    <p>아래 편집기는 내 초안입니다. 다시 편집하면 충돌 선택이 초기화됩니다.</p>
  </section>;
}
type DataView = "chart" | "edit";
type DraftCopy = { base: KitDataVersion; content: string; viewMode?: DataView };

import { SceneOwner } from "./SceneOwner";

export function DataPanel() {
  const activeProject = useVE(state => state.activeProject);
  return <ProjectDataPanel key={activeProject} activeProject={activeProject} />;
}

function ProjectDataPanel({ activeProject }: { activeProject: string }) {
  const { buildDevKit, buildBalanceSheet, devKitBusy, devKitPhase, explainDataFile, dataExplain, dataExplainBusy } = useVE();
  const [files, setFiles] = useState<KitFile[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [base, setBase] = useState<KitDataVersion | null>(null);
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [saving, setSaving] = useState(false);
  const [jsonErr, setJsonErr] = useState("");
  const [syncUnavailable, setSyncUnavailable] = useState(false);
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState<ConflictedEdit | null>(null);
  const [choices, setChoices] = useState<Record<string, "mine" | "saved">>({});
  const [viewMode, setViewMode] = useState<DataView>("chart");
  const editNumber = useRef(0);
  const openNumber = useRef(0);
  const dirty = !!base && content !== base.content;
  const draftKey = (path: string) => "ve-data-draft:" + activeProject + ":" + path;
  const lastKey = "ve-data-current:" + activeProject;

  const dataFiles = useMemo(() => files.filter((f) => isData(f.path)).sort((a, b) => a.path.localeCompare(b.path)), [files]);

  const load = async () => {
    if (!activeProject) return;
    setLoading(true);
    setFiles(await listKitFiles(activeProject));
    setLoading(false);
  };

  const checkJson = (file: string, value: string) => {
    if (/\.json$/i.test(file)) {
      try {
        JSON.parse(value.replace(/^\uFEFF/, ""));
        if (file === BATTLE_BALANCE_FILE && !parseBattleBalance(value)) {
          setJsonErr("schema 1과 36~180틱의 정수 예고 시간이 필요합니다.");
          return;
        }
      }
      catch (error) { setJsonErr(error instanceof Error ? error.message : "형식 확인"); return; }
    }
    setJsonErr("");
  };

  const open = async (path: string) => {
    if (saving) return;
    const request = ++openNumber.current;
    setSyncUnavailable(false);
    setSel(path);
    setBase(null);
    setContent("");
    setOpening(true);
    setConflict(null);
    setChoices({});
    setNotice("");
    setJsonErr("");
    let draft: DraftCopy | null = null;
    try {
      const saved = JSON.parse(sessionStorage.getItem(draftKey(path)) || "null");
      if (typeof saved?.base?.content === "string" && typeof saved?.base?.version === "string" && typeof saved.content === "string") draft = saved;
      sessionStorage.setItem(lastKey, path);
    } catch { /* 세션 저장이 비활성화됐다면 서버 원본을 연다. */ }

    try {
      const data = await readKitData(activeProject, path);
      if (openNumber.current !== request) return;
      if (draft && draft.content === data.content) {
        draft = null;
        try { sessionStorage.removeItem(draftKey(path)); } catch { /* 서버가 현재 내용을 보관하고 있다. */ }
      }
      setBase(draft?.base ?? data);
      setContent(draft?.content ?? data.content ?? "");
      if (draft) {
        setViewMode(draft.viewMode === "chart" ? "chart" : "edit");
        setNotice(data.version === draft.base.version ? "이 탭의 저장 전 변경을 다시 열었습니다." : "동료가 파일을 바꿨습니다. 저장할 때 변경을 비교합니다.");
      }
      checkJson(path, draft?.content ?? data.content ?? "");
    } catch (error) {
      if (openNumber.current !== request) return;
      if (draft) {
        setBase(draft.base);
        setContent(draft.content);
        setViewMode(draft.viewMode === "chart" ? "chart" : "edit");
        setNotice("서버를 열지 못했습니다. 이 탭에 남긴 변경을 다시 열었습니다.");
        checkJson(path, draft.content);
      } else setNotice(error instanceof Error ? error.message : "데이터 파일 읽기 실패");
    } finally { if (openNumber.current === request) setOpening(false); }
  };

  useEffect(() => {
    if (!devKitBusy) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProject, devKitBusy]);

  useEffect(() => {
    try {
      const previous = sessionStorage.getItem(lastKey);
      if (previous && isData(previous)) void open(previous);
    } catch { /* 세션 저장이 비활성화됐습니다. */ }
    return () => { openNumber.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProject]);

  useEffect(() => {
    if (!sel || !base?.version || opening || saving || conflict) return;
    const controller = new AbortController();
    let version = base.version;
    let pending = false;
    const poll = async () => {
      if (pending || document.hidden) return;
      const edit = editNumber.current, opened = openNumber.current;
      pending = true;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
        const data = await pollKitData(activeProject, sel, version, signal);
        if (controller.signal.aborted || opened !== openNumber.current) return;
        setSyncUnavailable(false);
        if (!data?.version || data.content === null || edit !== editNumber.current) return;
        version = data.version;
        if (dirty) {
          setNotice("동료가 새 버전을 저장했습니다. 내 초안은 저장할 때 비교합니다.");
        } else {
          setBase(data);
          setContent(data.content);
          checkJson(sel, data.content);
          setNotice("동료가 저장한 최신 값을 반영했습니다.");
        }
      } catch {
        if (!controller.signal.aborted && opened === openNumber.current) setSyncUnavailable(true);
      } finally { pending = false; }
    };
    const timer = window.setInterval(poll, 4000);
    window.addEventListener("online", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("online", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [activeProject, sel, base, opening, saving, conflict, dirty]);

  const persistDraft = (value: string, mode: DataView) => {
    if (!sel || !base) return;
    try {
      if (value === base.content) sessionStorage.removeItem(draftKey(sel));
      else sessionStorage.setItem(draftKey(sel), JSON.stringify({ base, content: value, viewMode: mode }));
    } catch { setNotice("이 탭의 임시 저장 공간을 사용할 수 없습니다. 저장을 마칠 때까지 화면을 열어 두세요."); }
  };

  const onEdit = (value: string) => {
    editNumber.current++;
    if (!sel || !base) return;
    setContent(value);
    setConflict(null);
    setChoices({});
    checkJson(sel, value);
    persistDraft(value, viewMode);
  };

  const save = async () => {
    if (!sel || !base || !dirty || jsonErr || saving) return;
    editNumber.current++;
    setSaving(true);
    try {
      const resolution = conflict ? { conflictVersion: conflict.currentVersion, choices } : undefined;
      const result = await saveKitData(activeProject, sel, base, content, resolution);
      if (!result.ok) {
        setConflict(result);
        setChoices({});
        setNotice(conflict && result.currentVersion !== conflict.currentVersion
          ? "검토하는 동안 동료가 다시 저장했습니다. 갱신된 서버 값을 보고 다시 선택하세요."
          : result.error);
        return;
      }
      setBase(result.data.content === null ? null : result.data);
      setContent(result.data.content ?? "");
      setConflict(null);
      setChoices({});
      try {
        const key = draftKey(sel);
        const pending: DraftCopy | null = JSON.parse(sessionStorage.getItem(key) || "null");
        if (pending?.base.version === base.version && pending.content === content) sessionStorage.removeItem(key);
      } catch { /* 저장 완료 상태는 서버 응답으로 유지한다. */ }
      setNotice(result.merged ? "동료 변경과 대조한 결과를 저장했습니다." : "저장했습니다.");
      await load();
    } catch (error) {
      setNotice((error instanceof Error ? error.message : "저장 실패") + " · 편집 내용은 이 탭에 남습니다.");
    } finally { setSaving(false); }
  };

  const discardDraft = async () => {
    if (!sel || !dirty || saving || opening) return;
    const request = openNumber.current;
    const confirmed = await uiConfirm("내 밸런스 초안을 버릴까요?", {
      message: "서버에 저장된 최신 값을 읽은 뒤 이 탭의 변경을 지웁니다.",
      confirmLabel: "초안 버리기", danger: true,
    });
    if (!confirmed || request !== openNumber.current) return;
    setOpening(true);
    try {
      const latest = await readKitData(activeProject, sel);
      if (request !== openNumber.current) return;
      if (latest.content === null) {
        setNotice("서버에서 파일을 찾을 수 없어 초안을 유지했습니다.");
        return;
      }
      sessionStorage.removeItem(draftKey(sel));
      setBase(latest);
      setContent(latest.content);
      setConflict(null);
      setChoices({});
      checkJson(sel, latest.content);
      setNotice("초안을 버리고 최신 저장본을 열었습니다.");
    } catch {
      if (request === openNumber.current) setNotice("초안을 유지했습니다. 서버 연결과 탭 저장 공간을 확인하세요.");
    } finally {
      if (request === openNumber.current) setOpening(false);
    }
  };

  const newDataFile = async (suggestedName?: string, initialCsv?: string) => {
    if (saving || opening) return;
    const name = (suggestedName ?? await uiPrompt("새 데이터 파일", {
      message: "CSV 또는 JSON 파일 이름을 입력하세요.", defaultValue: "data.json", confirmLabel: "만들기",
    }))?.trim();
    if (!name) return;
    if (!isData(name)) { await uiAlert("파일 이름 끝에 .csv 또는 .json을 붙여 주세요."); return; }
    const battle = name.toLowerCase() === BATTLE_BALANCE_FILE.toLowerCase();
    const path = battle ? BATTLE_BALANCE_FILE : name.includes("/") ? name : "data/" + name;
    const template = initialCsv ?? (battle ? battleBalanceTemplate : /\.csv$/i.test(name) ? "id,name,value\n" : "[]\n");
    editNumber.current++;
    setSaving(true);
    try {
      const result = await saveKitData(activeProject, path, { content: null, version: null }, template);
      if (!result.ok && !battle) {
        void uiAlert("같은 이름의 데이터 파일이 이미 있습니다. 다른 이름을 선택하세요.");
        return;
      }
      await load();
      await open(path);
    } catch (error) {
      void uiAlert(error instanceof Error ? error.message : "파일 생성 실패");
    } finally { setSaving(false); }
  };

  return (
    <section className="data-view">
      <div className="data-head">
        <div>
          <b>🧮 게임 데이터</b>
          <span className="dim"> — JSON/CSV로 분리된 밸런스·경제·콘텐츠 테이블 ({dataFiles.length}개)</span>
        </div>
        <div className="data-head-actions">
          <SceneOwner />
          <button className="btn small" disabled={saving || opening} onClick={() => void newDataFile()} title="빈 데이터 파일 생성">
            ＋ 새 파일
          </button>
          <button
            className="btn small primary"
            onClick={() => void buildBalanceSheet()}
            disabled={devKitBusy}
            title="밸런스 디자이너가 기획의 확정 수치를 근거로 밸런싱 시트(CSV)+근거 README만 생성합니다 — 개발 킷 전체보다 빠름"
          >
            {devKitBusy ? "생성 중…" : "⚖️ 밸런스 시트 생성"}
          </button>
          <button
            className="btn small"
            onClick={() => void buildDevKit()}
            disabled={devKitBusy}
            title="밸런스 디자이너가 현재 기획을 근거로 데이터 테이블(CSV) 등을 생성합니다"
          >
            {devKitBusy ? "생성 중…" : "🤖 데이터 생성 (개발 킷)"}
          </button>
        </div>
      </div>
      {devKitBusy && devKitPhase && <div className="data-phase dim">{devKitPhase}</div>}

      <div className="data-body">
        <div className="data-list">
          {loading && <div className="empty-hint">불러오는 중…</div>}
          {!loading && dataFiles.length === 0 && (
            <div className="empty-hint" style={{ fontSize: 12.5 }}>
              데이터 파일이 없습니다.
              <br />
              <button type="button" className="btn small" disabled={!activeProject || saving || opening}
                onClick={() => void newDataFile("성장-예시.csv", "레벨,직업,피해,체력\n1,전사,12,120\n5,전사,24,200\n1,마법사,18,80\n5,마법사,36,140\n")}>
                성장 밸런스 예시로 시작
              </button>
            </div>
          )}
          {!loading && activeProject && !dataFiles.some(file => file.path.toLowerCase() === BATTLE_BALANCE_FILE.toLowerCase()) &&
            <button className="btn small" disabled={saving || opening} onClick={() => void newDataFile(BATTLE_BALANCE_FILE)}>
              잔불지기 전투 밸런스 만들기
            </button>}
          {dataFiles.map((f) => (
            <button key={f.path} className={`data-file ${sel === f.path ? "on" : ""}`} disabled={saving} onClick={() => void open(f.path)}>
              <div className="data-file-top">
                <span className="data-file-ico">{f.path.endsWith(".json") ? "🔧" : "📊"}</span>
                <span className="data-file-name">{f.path.replace(/^data\//, "")}</span>
                <span className="data-file-size dim">{(f.size / 1024).toFixed(1)}KB</span>
              </div>
              <div className="data-file-desc">{describeFile(f.path)}</div>
            </button>
          ))}
        </div>

        <div className="data-editor">
          {!sel ? (
            <div className="empty-hint">왼쪽에서 파일을 선택하면 여기서 편집할 수 있습니다.</div>
          ) : (
            <>
              <div className="data-editor-head">
                <code>{sel}</code>{activeProject && base?.version && <DocumentInvites key={activeProject+"/"+sel} project={activeProject} file={sel}/> }
                {jsonErr && <span className="data-json-err">⚠️ JSON 오류: {jsonErr.slice(0, 60)}</span>}
                {/\.csv$/i.test(sel) && (
                  <button
                    className={`btn tiny ${viewMode === "chart" ? "primary" : ""}`}
                    style={{ marginLeft: "auto" }}
                    onClick={() => {
                      const mode = viewMode === "chart" ? "edit" : "chart";
                      setViewMode(mode);
                      if (dirty && !saving && !opening && !conflict) persistDraft(content, mode);
                    }}
                    title="수치를 곡선으로 한눈에 / 원본 편집 전환"
                  >
                    {viewMode === "chart" ? "원본 편집" : "밸런스 표·차트"}
                  </button>
                )}
                <a
                  className="btn tiny"
                  href={kitFileUrl(activeProject, sel)}
                  target="_blank"
                  rel="noreferrer"
                  style={/\.csv$/i.test(sel) ? undefined : { marginLeft: "auto" }}
                >
                  ↗ 열기
                </a>
                {dirty && <button className="btn tiny" disabled={saving || opening} onClick={() => void discardDraft()}>초안 버리기</button>}
                <button className="btn tiny primary" onClick={() => void save()} disabled={saving || opening || !dirty || !!jsonErr || !!conflict && conflict.conflicts.some(entry => !choices[entry.key])}>
                  {saving ? "저장…" : conflict ? "선택한 값 저장" : dirty ? "💾 저장" : "저장됨"}
                </button>
              </div>
              {syncUnavailable && <p role="status">공동 편집 상태를 확인할 수 없습니다. {dirty ? "내 초안을 유지하고 있습니다." : "마지막으로 읽은 값을 표시하고 있습니다."} 연결되면 다시 확인합니다.</p>}
              {notice && <p role="status" style={{ margin: "8px 12px" }}>{notice}</p>}
              {opening && <p role="status" style={{ margin: "8px 12px" }}>데이터 파일을 읽고 있습니다…</p>}
              {conflict && <section className="knowledge-form" aria-label="데이터 편집 충돌">
                {conflict.conflicts.map(entry => <fieldset key={entry.key} disabled={saving}>
                  <legend>{conflictFieldTitle(sel, entry.path)}</legend>
                  <NumericConflictPreview entry={entry} choice={choices[entry.key]} />
                  <details><summary>처음 열었던 값</summary><pre className="max-h-56 overflow-auto">{entry.base}</pre></details>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 16 }}>
                    <label><input type="radio" name={"edit:" + entry.key} checked={choices[entry.key] === "saved"}
                      onChange={() => setChoices(previous => ({ ...previous, [entry.key]: "saved" }))} /> 서버에 저장된 값
                      <pre className="max-h-56 overflow-auto whitespace-pre-wrap">{entry.saved}</pre></label>
                    <label><input type="radio" name={"edit:" + entry.key} checked={choices[entry.key] === "mine"}
                      onChange={() => setChoices(previous => ({ ...previous, [entry.key]: "mine" }))} /> {entry.key==="recheck" ? "내 초안과 최신 값을 합친 결과" : "내 편집 값"}
                      <pre className="max-h-56 overflow-auto whitespace-pre-wrap">{entry.mine}</pre></label>
                  </div>
                </fieldset>)}
                {sel === BATTLE_BALANCE_FILE && <MergedBattlePreview conflict={conflict} choices={choices} project={activeProject} baseline={base?.content ?? ""} />}
              </section>}
              {sel === BATTLE_BALANCE_FILE && !opening && <BattleTimingEditor project={activeProject} content={content} baseline={base?.content ?? undefined} disabled={!base || saving} update={onEdit} />}
              {sel === BATTLE_BALANCE_FILE && base?.version && !dirty && !opening && !saving &&
                <UnityBalanceTransfer key={JSON.stringify([activeProject, base.version])} project={activeProject} version={base.version} />}
              {/\.csv$/i.test(sel) && viewMode === "chart" ? (
                <div className="data-chart"><BalanceGrid key={sel} project={activeProject} file={sel} content={content} baseline={base?.content ?? undefined} disabled={!base || opening || saving} update={onEdit} />
                </div>
              ) : (
                <textarea
                  className="data-textarea"
                  value={content}
                  disabled={!base || saving || opening}
                  onChange={(e) => onEdit(e.target.value)}
                  spellCheck={false}
                />
              )}
              {/* 🎓 데이터 도우미 — 파일은 안 건드리고 아래에서 "왜 이 값인지·장점"을 해설 */}
              <div className="data-helper">
                <div className="data-helper-head">
                  <b>🎓 데이터 도우미</b>
                  <span className="dim">이 표가 왜 이런 값인지, 근거와 장점을 밸런스 디자이너가 해설합니다 — 파일은 수정하지 않습니다</span>
                  <button
                    className="btn tiny primary"
                    disabled={dataExplainBusy !== ""}
                    onClick={() => void explainDataFile(sel, content)}
                  >
                    {dataExplainBusy === sel ? "해설 작성 중…" : dataExplain[sel] ? "🔄 다시 해설" : "🎓 해설 요청"}
                  </button>
                </div>
                {dataExplain[sel] && (
                  <div className="data-helper-body">
                    <Markdown text={dataExplain[sel]} />
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
