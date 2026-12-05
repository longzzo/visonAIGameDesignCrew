import { describe, expect, it } from "vitest";
import { cueTimingMarkdown, readCueTiming } from "../server/cue-timing";

function fixture() {
  return {
    schema: 1, source: "emberkeeper-cue-timing", cameraMode: "offscreen", buildGuid: "a".repeat(32), unity: "6000.3.10f1", graphics: "fixture GPU", driver: "driver",
    graphicsApi: "Direct3D11", renderedScene: "FirstRoom", renderPipeline: "Built-in", width: 1280, height: 720, qualityLevel: 2, antialiasing: 4,
    vSync: 0, ticksPerSecond: 60, cueTargetFps: 60, gpuTargetFps: 120, warmupFrames: 120, collectionFrames: 120, frameTimingEnabled: true,
    cues: [false, true].flatMap(highContrast => ["pressure", "charge", "steam"].map(kind => ({ kind, highContrast, damage: 1,
      warningTick: 30, damageTick: 82, warningFrame: 45, damageFrame: 97, firstRenderedMs: 10, damageMs: 850 }))),
    windows: [0, 20, 20, 0].map((rings, position) => ({ rings, collectedFrames: 120,
      samples: Array.from({ length: 120 }, (_, index) => ({ timestamp: String(position * 120 + index + 1),
        cpuMs: 8, gpuMs: index < 114 ? (rings ? (position === 1 ? 2 : 4) : 1) : 99 })) })),
  };
}
const parse = (value: unknown) => readCueTiming(Buffer.from(JSON.stringify(value)));

describe("Windows 전투 계측", () => {
  it("원시 표본에서 p95와 양쪽 기준 중 큰 차이를 계산한다", () => {
    const view = parse({ ...fixture(), gpuWorstDelta: 0 });
    expect(view.cues[0]).toMatchObject({ elapsedMs: 840, ticks: 52, frames: 52 });
    expect(view.windows.map(window => window.gpuP95)).toEqual([1, 2, 4, 1]);
    expect(view.gpuWorstDelta).toBe(3);
    expect(cueTimingMarkdown(view)).toContain("2 ms 기준 미달");
  });
  it("GPU 표본이 80%에 미달하거나 GPU 수집이 꺼져 있으면 판정을 보류한다", () => {
    const input = fixture();
    for (const row of input.windows[2].samples.slice(0, 25)) row.gpuMs = 0;
    expect(parse(input).windows[2]).toMatchObject({ cpuSamples: 120, gpuSamples: 95, gpuP95: null, cpuP95: 8 });
    expect(parse(input).gpuWorstDelta).toBeNull();
    expect(parse({ ...fixture(), frameTimingEnabled: false }).gpuWorstDelta).toBeNull();
  });
  it("프레임 복제, 다른 부하 순서, 피해 이후 렌더링을 거절한다", () => {
    const duplicate = fixture();
    duplicate.windows[1].samples[0].timestamp = "120";
    expect(() => parse(duplicate)).toThrow(/표본/);
    const changedLoad = fixture();
    changedLoad.windows[2].rings = 10;
    expect(() => parse(changedLoad)).toThrow(/표본/);
    const late = fixture();
    late.cues[0].warningFrame = late.cues[0].damageFrame;
    expect(() => parse(late)).toThrow(/표본/);
  });
});
