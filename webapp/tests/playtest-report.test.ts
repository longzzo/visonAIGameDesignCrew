import { describe, expect, it } from "vitest";
import { parsePlaytestReport, summarizeBuildPacing, summarizePlaytest, type PlaytestEvent, type PlaytestReport } from "../shared/playtest-report";

function fixture(events: PlaytestEvent[]): PlaytestReport {
  return {
    schema: 1, game: "emberkeeper", sessionId: "1".repeat(32), buildGuid: "2".repeat(32), capture: "automated",
    endedBy: "export", durationMs: 1200, truncated: false,
    events: [
      { kind: "start", atMs: 0, room: 1, value: "", afterDefeat: false },
      ...events,
      { kind: "stop", atMs: 1200, room: 0, value: "", afterDefeat: false },
    ],
  };
}

describe("《잔불지기》 배기 회랑 플레이테스트", () => {
  it("이전 수문 강화 기록과 새 회랑 기록을 함께 읽는다", () => {
    const previous = fixture([{ kind: "upgrade_chosen", atMs: 300, room: 2, value: "HotWick", afterDefeat: false }]);
    const current = fixture([
      { kind: "upgrade_chosen", atMs: 300, room: 5, value: "HotWick", afterDefeat: false },
      { kind: "vent_hit", atMs: 400, room: 5, value: "", afterDefeat: false },
      { kind: "room_cleared", atMs: 1000, room: 5, value: "", afterDefeat: false },
    ]);
    expect(summarizePlaytest(parsePlaytestReport(previous)).ventHits).toBe(0);
    expect(summarizePlaytest(parsePlaytestReport(current)).ventHits).toBe(1);
  });

  it("밸브 회랑 밖 배기 피해나 수문 밖 귀환을 거절한다", () => {
    expect(() => parsePlaytestReport(fixture([{ kind: "vent_hit", atMs: 300, room: 1, value: "", afterDefeat: false }]))).toThrow("이벤트");
    expect(() => parsePlaytestReport(fixture([{ kind: "returned", atMs: 300, room: 5, value: "", afterDefeat: false }]))).toThrow("이벤트");
  });
});

describe("첫 귀환 시간 집계", () => {
  it("같은 빌드의 직접 플레이에서 첫 귀환을 찾고 8분과 12분을 범위에 포함한다", () => {
    const buildGuid = "2".repeat(32);
    const session = (firstReturnMs: number | null, overrides = {}) => ({
      ...summarizePlaytest(fixture([])), buildGuid, capture: "player" as const, firstReturnMs, ...overrides,
    });
    const measured = summarizeBuildPacing([
      session(479_999), session(480_000), session(720_000), session(720_001), session(null),
      session(600_000, { capture: "automated" }), session(600_000, { truncated: true }), session(600_000, { buildGuid: "3".repeat(32) }),
    ], buildGuid);
    expect(measured).toEqual({ direct: 5, returned: 4, unfinished: 1, median: 600_000, under: 1, target: 2, over: 1 });
    expect(summarizeBuildPacing([], buildGuid).median).toBeNull();
  });
});
