import { measurePixelChanges } from "../lib/pixel-changes";
import { PixelChangeBounds } from "./PixelChangeBounds";
import { ArtReportReceipt } from "./ArtReportReceipt";
import { saveReportWithReceipt } from "../lib/reports";
import { literal } from "../lib/markdown-literal";
import { useRef, useState } from "react";
import type { AssetImage, AssetRecord } from "../../server/asset-store.mjs";

type Point = { x: string; y: string };

function samplePair(image: HTMLImageElement, points: Point[]) {
  const canvas = document.createElement("canvas");
  canvas.width = 2;
  canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("이미지 픽셀을 읽을 수 없습니다.");
  const colors = points.map(({ x, y }, index) => {
    ctx.drawImage(image, Number(x), Number(y), 1, 1, index, 0, 1, 1);
    return Array.from(ctx.getImageData(index, 0, 1, 1).data);
  });
  const rgb = colors.map(color => color.slice(0, 3).join(", ")).join(" / ");
  if (colors.some(color => color[3] !== 255)) return "투명 픽셀 포함 · 배경 합성 후 측정 필요";
  const luminance = colors.map(color => color.slice(0, 3).reduce((sum, byte, index) => {
    const s = byte / 255;
    return sum + [0.2126, 0.7152, 0.0722][index] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
  }, 0));
  const ratio = (Math.max(...luminance) + 0.05) / (Math.min(...luminance) + 0.05);
  return ratio.toFixed(2) + ":1 · RGB " + rgb;
}

export function AssetContrastReview({ record, before, after, busy, run }: {
  record: AssetRecord; before: AssetImage; after: AssetImage; busy: boolean; run: (operation: () => Promise<void>) => Promise<void>;
}) {
  const original = useRef<HTMLImageElement>(null);
  const revised = useRef<HTMLImageElement>(null);
  const [points, setPoints] = useState<Point[]>([{ x: "", y: "" }, { x: "", y: "" }]);
  const [active, setActive] = useState(0);
  const [result, setResult] = useState("");
  const [changes, setChanges] = useState<ReturnType<typeof measurePixelChanges> | null>(null);
  const [receipt, setReceipt] = useState<Awaited<ReturnType<typeof saveReportWithReceipt>> | null>(null);
  const [changeError, setChangeError] = useState("");
  const [report, setReport] = useState("");
  const [contrastReceipt, setContrastReceipt] = useState<{
    markdown: string; receipt: Awaited<ReturnType<typeof saveReportWithReceipt>>;
  } | null>(null);
  const { width, height } = before.raster;
  const beforeVersion = record.candidates.findIndex(item => item.id === before.id) + 1;
  const afterVersion = record.candidates.findIndex(item => item.id === after.id) + 1;
  const pair = `시안 ${beforeVersion} → 시안 ${afterVersion}`;
  const comparison = { id: record.id, revision: record.revision, beforeId: before.id, afterId: after.id };
  function change(index: number, point: Point) {
    if (changes?.region) { setChanges(null); setReceipt(null); }
    setResult("");
    setReport("");
    setPoints(previous => previous.map((value, i) => i === index ? point : value));
  }
  const valid = points.every(({ x, y }) => /^\d+$/.test(x) && /^\d+$/.test(y) && Number(x) < width && Number(y) < height);
  const [first, last] = points;
  const selection = valid ? {
    x: Math.min(Number(first.x), Number(last.x)), y: Math.min(Number(first.y), Number(last.y)),
    width: Math.abs(Number(last.x) - Number(first.x)) + 1, height: Math.abs(Number(last.y) - Number(first.y)) + 1,
  } : null;
  const regionLabel = changes?.outside ? "수정 허용 영역" : "보호 영역";
  const border = changes?.border;
  const warning = border && !border[1].clear && !border[1].partial
    ? "수정본 가장자리가 모두 불투명합니다. 배경 위에 겹치는 시안이라면 사각 테두리가 보이는지 확인하세요."
    : "가장자리 측정만으로 이미지 내부나 Unity 합성 결과는 판단할 수 없습니다.";
  function measure(region?: { x: number; y: number; width: number; height: number }, outside = false) {
    setReceipt(null);
    try {
      if (!original.current || !revised.current) throw new Error("시안을 불러온 뒤 다시 시도하세요.");
      setChanges(measurePixelChanges(original.current, revised.current, region, outside)); setChangeError("");
    } catch (error) { setChanges(null); setChangeError(error instanceof Error ? error.message : "픽셀 비교 실패"); }
  }
  return <details>
    <summary>픽셀 차이와 두 지점 명암 대비 측정 · 가장자리 투명도</summary>
    <p>{pair}</p>
    {width !== after.raster.width || height !== after.raster.height ? <p>같은 좌표를 비교하려면 두 이미지의 크기가 같아야 합니다.</p> : <>
      <p>원본에서 두 점을 클릭하거나 아래에 좌표를 입력하세요. 보호 영역은 사각형의 맞은편 모서리를, 명암 대비는 표식과 배경을 선택하세요.</p>
      <img hidden ref={original} alt="" src={"data:" + before.raster.mime + ";base64," + before.base64} />
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" className="block max-w-full cursor-crosshair" role="img" aria-label="측정할 원본"
        onClick={event => {
          const matrix = event.currentTarget.getScreenCTM();
          if (!matrix) return;
          const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
          const x = Math.floor(point.x), y = Math.floor(point.y);
          if (x < 0 || y < 0 || x >= width || y >= height) return;
          change(active, { x: String(x), y: String(y) });
          setActive(1 - active);
        }}>
        <image href={"data:" + before.raster.mime + ";base64," + before.base64} width={width} height={height} />
        {selection && <g aria-label="선택한 보호 영역">
          <rect {...selection} fill="none" stroke="black" strokeWidth={3} vectorEffect="non-scaling-stroke" />
          <rect {...selection} fill="none" stroke="white" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
        </g>}
      </svg>
      {selection && <p>선택 범위 · 좌상단 ({selection.x}, {selection.y}) · {selection.width}×{selection.height}픽셀</p>}
      <img hidden ref={revised} alt="" src={"data:" + after.raster.mime + ";base64," + after.base64} />
      <button type="button" className="btn" disabled={busy} onClick={() => measure()}>전체 픽셀 차이 측정</button>
      <small>가장자리 투명도도 함께 비교합니다.</small>
      <button type="button" className="btn" disabled={busy || !selection} onClick={() => selection && measure(selection)}>선택한 두 점을 모서리로 보호 영역 검사</button>
      <button type="button" className="btn" disabled={busy || !selection} onClick={() => selection && measure(selection, true)}>선택 범위 바깥의 변경 검사</button>
      {changeError && <p role="alert">{changeError}</p>}
      {changes && <div role="status">
        {changes.region && <p>{regionLabel} ({changes.region.x}, {changes.region.y}) · {changes.region.width}×{changes.region.height}픽셀 · {changes.outside && "범위 밖 "}{changes.count ? "변경 있음" : "변경 없음"}</p>}
        <p>표시 색이 바뀐 픽셀 {changes.count.toLocaleString("ko-KR")}개</p>
        {border && <div className="md">
          <table aria-label="가장자리 투명도">
            <caption>바깥쪽 한 줄의 픽셀 수 · 모서리는 한 번만 집계</caption>
            <thead><tr><th>시안</th><th>투명</th><th>반투명</th><th>불투명</th></tr></thead>
            <tbody>{border.map((row, i) => <tr key={i}><th scope="row">{i ? afterVersion : beforeVersion}</th>
              <td>{row.clear}</td><td>{row.partial}</td><td>{row.opaque}</td></tr>)}</tbody>
          </table>
          <p>{warning}</p>
        </div>}
        {changes.count > 0 && <><p>변경 영역의 경계 · 좌상단 ({changes.left}, {changes.top}) · {changes.width}×{changes.height}픽셀</p>
          <p>{changes.first}</p>
          <PixelChangeBounds src={`data:${after.raster.mime};base64,${after.base64}`} width={width} height={height} changes={changes} />
          <details><summary>변경된 범위의 수정 전후 확대</summary>
            <table width="100%" aria-label="변경 범위 수정 전후 비교">
              <colgroup><col width="50%" /><col width="50%" /></colgroup>
              <thead><tr><th scope="col">수정 전</th><th scope="col">수정 후</th></tr></thead>
              <tbody><tr>{[before, after].map((image, index) => {
              const label = index === 0 ? "수정 전" : "수정 후";
              return <td key={label}>
                <svg viewBox={`0 0 ${changes.width} ${changes.height}`} width="100%" height="192" role="img" aria-label={label + " 변경 범위 확대"}>
                  <svg width={changes.width} height={changes.height} overflow="hidden">
                    <image x={-changes.left} y={-changes.top} width={width} height={height} imageRendering="pixelated"
                      href={`data:${image.raster.mime};base64,${image.base64}`} />
                  </svg>
                </svg>
              </td>;
            })}</tr></tbody></table>
          </details></>}
        {receipt ? <ArtReportReceipt project={record.project} receipt={receipt} label="픽셀 측정 보고서" busy={busy} run={run} />
          : <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => {
            const title = `${changes.outside ? "수정 범위 밖 검사" : changes.region ? "보호 영역 검사" : "픽셀 차이"} · ${record.spec.title} · ${pair} · v${record.revision}`;
            const markdown = ["# 리터치 픽셀 차이 측정", "", literal([
              record.spec.title, `프로젝트 ${record.project} · 에셋 ${record.id} · 대장 개정 ${record.revision}`,
              `수정 전 · ${before.name} · SHA-256 ${before.raster.sha256}`, `수정 후 · ${after.name} · SHA-256 ${after.raster.sha256}`,
              `비교 크기 · ${width}×${height} · 브라우저에서 디코딩한 RGBA 기준`,
              ...(changes.region ? [`${regionLabel} · 좌상단 (${changes.region.x}, ${changes.region.y}) · ${changes.region.width}×${changes.region.height}픽셀`] : []),
              ...(changes.outside ? ["측정 대상 · 수정 허용 사각형 바깥"] : []),
              `표시 색이 바뀐 픽셀 ${changes.count}개`,
              ...(border ? [...border.map((row, i) => `시안 ${i ? afterVersion : beforeVersion} 가장자리 1픽셀 · 투명 ${row.clear} · 반투명 ${row.partial} · 불투명 ${row.opaque}`), warning] : []),
              ...(changes.count ? [`변경 영역의 경계 · 좌상단 (${changes.left}, ${changes.top}) · ${changes.width}×${changes.height}픽셀`, changes.first] : []),
            ])].join("\n");
            setReceipt(await saveReportWithReceipt(record.project, "art", title, markdown, "report", comparison));
          })}>픽셀 측정 결과를 보고서함에 저장</button>}
      </div>}
      {points.map((point, i) => <fieldset key={i}>
        <legend>{i === 0 ? "표식" : "배경"}</legend>
        {(["x", "y"] as const).map(axis => <label key={axis}>{axis.toUpperCase()} <input type="number" min={0} max={(axis === "x" ? width : height) - 1}
          value={point[axis]} onFocus={() => setActive(i)} onChange={event => change(i, { ...point, [axis]: event.target.value })} /></label>)}
      </fieldset>)}
      <p>다음 클릭 위치 · {active === 0 ? "표식" : "배경"}</p>
      <button type="button" className="btn" disabled={!valid} onClick={() => {
        try {
          if (!original.current?.naturalWidth || !revised.current?.naturalWidth) throw new Error("이미지가 로드된 뒤 다시 측정하세요.");
          const first = samplePair(original.current, points), second = samplePair(revised.current, points);
          setResult("수정 전 " + first + " → 수정 후 " + second);
          setReport([
            "# 에셋 명암 대비 측정", "",
            `에셋 ${record.id} · 대장 개정 ${record.revision} · 측정 시각 ${new Date().toISOString()}`, "",
            literal([`수정 전 · ${before.name} · ${before.id}`, `수정 후 · ${after.name} · ${after.id}`]), "",
            `이미지 크기 ${width} × ${height}px · 좌상단 기준 (x, y)`,
            `- 표식 (${points[0].x}, ${points[0].y})`, `- 배경 (${points[1].x}, ${points[1].y})`, "",
            "## 수정 전", "", first, "", "파일 SHA-256 · " + before.raster.sha256, "",
            "## 수정 후", "", second, "", "파일 SHA-256 · " + after.raster.sha256, "",
            "불투명한 두 지점의 sRGB 상대 휘도로 계산한 대비비입니다. 플레이 중 가독성과 아트 채택은 별도 검토 항목입니다.", "",
          ].join("\n"));
        } catch (error) {
          setReport("");
          setResult(error instanceof Error ? error.message : "픽셀 측정 실패");
        }
      }}>두 버전 측정</button>
      <output aria-live="polite">{result}</output>
      {report && <><a className="btn" download={`명암-대비-${record.id}-r${record.revision}-${beforeVersion}-${afterVersion}.md`}
        href={"data:text/markdown;charset=utf-8," + encodeURIComponent(report)}>측정 보고서 저장</a>
        {contrastReceipt?.markdown === report
          ? <ArtReportReceipt project={record.project} receipt={contrastReceipt.receipt} label="명암 대비 보고서" busy={busy} run={run} />
          : <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => {
            const title = `명암 대비 · ${record.spec.title} · ${pair} · v${record.revision}`;
            const saved = await saveReportWithReceipt(record.project, "art", title, report, "report", comparison);
            setContrastReceipt({ markdown: report, receipt: saved });
          })}>명암 대비를 보고서함에 저장</button>}
      </>}
    </>}
  </details>;
}
