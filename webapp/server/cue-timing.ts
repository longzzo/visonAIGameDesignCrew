import { createHash } from "node:crypto";
import { CUE_GPU_DELTA_MS, CUE_MIN_MS, CUE_NAMES, type CueTimingSummary } from "../shared/cue-timing.ts";

export class CueTimingFormatError extends Error {}

function invalid(): never { throw new CueTimingFormatError("Unity 전투 타이밍 보고서의 형식이나 표본 범위를 확인하세요."); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function integer(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) return invalid();
  return value;
}
function metric(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) return invalid();
  return value;
}
function label(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 160 || /[\x00-\x1f<>`]/.test(value)) return invalid();
  return value;
}
function p95(values: number[], minimum: number) {
  if (values.length < minimum) return null;
  values.sort((a, b) => a - b);
  return values[Math.ceil(.95 * values.length) - 1];
}

export function readCueTiming(bytes: Uint8Array): CueTimingSummary {
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { return invalid(); }
  const report = object(parsed);
  if (report.schema !== 1 || report.source !== "emberkeeper-cue-timing" || report.cameraMode !== "offscreen" || typeof report.buildGuid !== "string" || !/^[a-f0-9]{32}$/.test(report.buildGuid)
    || !Array.isArray(report.cues) || report.cues.length !== 6 || !Array.isArray(report.windows) || report.windows.length !== 4
    || typeof report.frameTimingEnabled !== "boolean") return invalid();
  const collectionFrames = integer(report.collectionFrames, 120, 360);
  const minimumSamples = Math.ceil(collectionFrames * .8);
  const seen = new Set<string>();
  const cues = report.cues.map<CueTimingSummary["cues"][number]>(raw => {
    const cue = object(raw);
    const { kind, highContrast } = cue;
    if ((kind !== "pressure" && kind !== "charge" && kind !== "steam") || typeof highContrast !== "boolean" || cue.damage !== 1) return invalid();
    const combination = `${kind}-${highContrast}`;
    if (seen.has(combination)) return invalid();
    seen.add(combination);
    const warningTick = integer(cue.warningTick, 1, 10_000);
    const warningFrame = integer(cue.warningFrame, 0, 50_000);
    const elapsedMs = metric(cue.damageMs, 0, 13_000) - metric(cue.firstRenderedMs, 0, 13_000);
    if (elapsedMs <= 0) return invalid();
    return { kind, highContrast, elapsedMs, ticks: integer(cue.damageTick, warningTick + 1, warningTick + 800) - warningTick,
      frames: integer(cue.damageFrame, warningFrame + 1, warningFrame + 3_000) - warningFrame };
  });
  let lastTimestamp = 0n;
  const windows = report.windows.map((raw, index) => {
    const entry = object(raw);
    const rings = [0, 20, 20, 0][index];
    if (entry.rings !== rings || entry.collectedFrames !== collectionFrames || !Array.isArray(entry.samples) || entry.samples.length > collectionFrames + 3) return invalid();
    const cpu: number[] = [], gpu: number[] = [];
    for (const rawSample of entry.samples) {
      const sample = object(rawSample);
      if (typeof sample.timestamp !== "string" || !/^[1-9]\d{0,19}$/.test(sample.timestamp)) return invalid();
      const timestamp = BigInt(sample.timestamp);
      if (timestamp <= lastTimestamp) return invalid();
      lastTimestamp = timestamp;
      const gpuMs = metric(sample.gpuMs, 0, 10_000);
      cpu.push(metric(sample.cpuMs, .00001, 10_000));
      if (report.frameTimingEnabled && gpuMs > 0) gpu.push(gpuMs);
    }
    return { rings, cpuSamples: cpu.length, gpuSamples: gpu.length, cpuP95: p95(cpu, minimumSamples), gpuP95: p95(gpu, minimumSamples) };
  });
  const [first, loadA, loadB, last] = windows.map(window => window.gpuP95);
  const gpuWorstDelta = first === null || loadA === null || loadB === null || last === null ? null : Math.max(loadA - first, loadB - last);
  return { id: createHash("sha256").update(bytes).digest("hex"), buildGuid: report.buildGuid, unity: label(report.unity), graphics: label(report.graphics),
    driver: label(report.driver), graphicsApi: label(report.graphicsApi), renderedScene: label(report.renderedScene), renderPipeline: label(report.renderPipeline),
    width: integer(report.width, 128, 16_384), height: integer(report.height, 128, 16_384), qualityLevel: integer(report.qualityLevel, 0, 15),
    antialiasing: integer(report.antialiasing, 0, 16), vSync: integer(report.vSync, 0, 4), ticksPerSecond: integer(report.ticksPerSecond, 1, 360),
    cueTargetFps: integer(report.cueTargetFps, 1, 360), gpuTargetFps: integer(report.gpuTargetFps, 1, 360), warmupFrames: integer(report.warmupFrames, 30, 1_200),
    collectionFrames, windows, cues, gpuWorstDelta };
}

export function cueTimingMarkdown(report: CueTimingSummary) {
  const ms = (value: number | null) => value === null ? "미측정" : `${value.toFixed(3)} ms`;
  const escape = (value: string) => value.replace(/[\\*_[\]()]/g, "\\$&");
  return ["# 전투 예고·GPU 계측", "", "가져온 Unity Player 계측 자료. 앱이 원본 표본에서 다시 계산했습니다.", "",
    `- 보고서의 빌드 GUID \`${report.buildGuid}\` · 원본 JSON SHA-256 \`${report.id}\``,
    `- Unity ${escape(report.unity)} · ${escape(report.graphics)} · ${escape(report.graphicsApi)} · ${escape(report.renderPipeline)} · ${escape(report.renderedScene)}`,
    `- 그래픽 장치 버전 ${escape(report.driver)} · ${report.width}×${report.height} · 품질 단계 ${report.qualityLevel} · MSAA ${report.antialiasing} · VSync ${report.vSync}`,
    `- 전투 ${report.ticksPerSecond}틱/초 · 렌더링 목표 ${report.cueTargetFps}FPS · GPU 계측 목표 ${report.gpuTargetFps}FPS`,
    "", "## 오프스크린 게임 카메라의 첫 예고부터 피해까지", "",
    "| 예고 | 표시 | 틱 | 렌더 프레임 | 시간 | 600 ms 기준 |", "| --- | --- | ---: | ---: | ---: | --- |",
    ...report.cues.map(cue => `| ${CUE_NAMES[cue.kind]} | ${cue.highContrast ? "고대비" : "표준"} | ${cue.ticks} | ${cue.frames} | ${ms(cue.elapsedMs)} | ${cue.elapsedMs >= CUE_MIN_MS ? "충족" : "미달"} |`),
    "", "## 고정 카메라의 압력파 윤곽 부하", "",
    `구간당 예열 ${report.warmupFrames}프레임 · 수집 ${report.collectionFrames}프레임. 양의 GPU 시간 표본이 구간별 80% 이상인 경우 p95를 계산합니다.`, "",
    "| 구간 | 추가 윤곽 | CPU 표본 | GPU 표본 | CPU p95 | GPU p95 |", "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...report.windows.map((window, index) => `| ${index + 1} | ${window.rings} | ${window.cpuSamples} | ${window.gpuSamples} | ${ms(window.cpuP95)} | ${ms(window.gpuP95)} |`),
    "", `인접 기준 대비 GPU p95 증가의 큰 값 · ${ms(report.gpuWorstDelta)} · ${report.gpuWorstDelta === null ? "판정 보류" : report.gpuWorstDelta <= CUE_GPU_DELTA_MS ? "2 ms 기준 충족" : "2 ms 기준 미달"}`,
    "", "결과는 기재된 장치·카메라·재현 입력과 추가 압력파 윤곽에 해당합니다. 화면 패널 표시 지연, 일반 플레이, 다른 장치와 전체 전투 부하는 별도 검증입니다.", ""].join("\n");
}
