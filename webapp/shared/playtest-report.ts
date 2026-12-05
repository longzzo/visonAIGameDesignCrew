export const PLAYTEST_MAX_BYTES = 256 * 1024;
const EVENT_KINDS = [
  "start", "first_ember", "room_cleared", "route_chosen", "upgrade_chosen", "defeat", "retry", "new_run", "returned", "vent_hit", "stop",
] as const;
const EVENT_VALUES: Partial<Record<PlaytestEventKind, readonly string[]>> = {
  route_chosen: ["DryWalk", "Turbine"],
  upgrade_chosen: ["HotWick", "ReinforcedGlass", "QuickFeet"],
  new_run: ["AtImpact", "TowardPlayer"],
};

export type PlaytestEventKind = typeof EVENT_KINDS[number];
export type PlaytestEvent = { kind: PlaytestEventKind; atMs: number; room: number; value: string; afterDefeat: boolean };
export const eventNames: Record<PlaytestEventKind, string> = {
  start: "테스트 시작", first_ember: "첫 불씨 회수", room_cleared: "방 통과", route_chosen: "경로 선택",
  upgrade_chosen: "강화 선택", defeat: "패배", retry: "방 재시작", new_run: "새 도전", returned: "귀환", stop: "기록 종료",
  vent_hit: "배기 피해",
};
const playtestChoices: Record<string, string> = {
  DryWalk: "마른 회랑", Turbine: "터빈실", HotWick: "뜨거운 심지", ReinforcedGlass: "두꺼운 유리",
  QuickFeet: "가벼운 발걸음", AtImpact: "타격 지점", TowardPlayer: "플레이어 방향",
};
const rooms = ["", "침수된 등대", "등대의 수문", "마른 회랑", "터빈실", "증기 밸브 회랑"];
export const playtestChoiceName = (value: string) => playtestChoices[value] ?? "";

export function timecode(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
}

export function playtestEventLocation(event: PlaytestEvent) {
  return [...new Set([rooms[event.room], playtestChoiceName(event.value)].filter(Boolean))].join(" · ");
}

export function playtestEventDescription(event: PlaytestEvent) {
  return [timecode(event.atMs), eventNames[event.kind], playtestEventLocation(event) || "세션", event.afterDefeat ? "패배 후" : ""].filter(Boolean).join(" · ");
}

export type PlaytestReport = {
  schema: 1;
  game: "emberkeeper";
  sessionId: string;
  buildGuid: string;
  capture: "player" | "automated";
  endedBy: "export" | "quit";
  durationMs: number;
  truncated: boolean;
  events: PlaytestEvent[];
};

export const PLAYTEST_FEEDBACK_CATEGORIES = {
  combat: "전투·타격감", readability: "화면·예고 가독성", input: "조작", pacing: "진행 속도", save: "저장·재시작", other: "기타",
} as const;
export type PlaytestFeedbackCategory = keyof typeof PLAYTEST_FEEDBACK_CATEGORIES;
export type PlaytestFeedback = {
  id: string; observer: string; category: PlaytestFeedbackCategory; note: string;
  eventIndex: number | null; recordedAt: number;
};

export function isPlaytestId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("플레이테스트 JSON 형식을 확인하세요.");
  return value as Record<string, unknown>;
}

function validTime(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;
}

export function parsePlaytestReport(input: unknown): PlaytestReport {
  const { schema, game, sessionId, buildGuid, capture, endedBy, durationMs, truncated, events } = record(input);
  if (schema !== 1 || game !== "emberkeeper" || !isPlaytestId(sessionId) || !isPlaytestId(buildGuid)
    || capture !== "player" && capture !== "automated" || endedBy !== "export" && endedBy !== "quit"
    || !validTime(durationMs) || typeof truncated !== "boolean"
    || !Array.isArray(events) || events.length < 2 || events.length > 1000) {
    throw new Error("《잔불지기》 플레이테스트 파일의 버전·빌드·세션을 확인하세요.");
  }
  let last = 0, seenFirstEmber = false;
  const normalized = events.map((inputEvent, index): PlaytestEvent => {
    const { kind: rawKind, atMs, room, value, afterDefeat } = record(inputEvent);
    if (typeof rawKind !== "string" || !EVENT_KINDS.includes(rawKind as PlaytestEventKind)) {
      throw new Error(`플레이테스트 이벤트 ${index + 1}의 종류를 확인하세요.`);
    }
    const kind = rawKind as PlaytestEventKind;
    const boundary = index === 0 ? "start" : index === events.length - 1 ? "stop" : null;
    const allowed = EVENT_VALUES[kind] ?? [""];
    if ((boundary ? kind !== boundary : kind === "start" || kind === "stop")
      || !validTime(atMs) || atMs < last || atMs > durationMs
      || typeof room !== "number" || !Number.isInteger(room)
      || typeof value !== "string" || !allowed.includes(value)
      || typeof afterDefeat !== "boolean" || afterDefeat && kind !== "retry" && kind !== "new_run"
      || (kind === "start" ? atMs !== 0 || room !== 1 : kind === "stop" ? atMs !== durationMs || room !== 0 : room < 1 || room > 5)
      || (kind === "route_chosen" && room !== (value === "DryWalk" ? 3 : 4))
      || (kind === "upgrade_chosen" && room !== 2 && room !== 5)
      || (kind === "vent_hit" && room !== 5)
      || (kind === "returned" && room !== 2)
      || (kind === "first_ember" && (seenFirstEmber || room !== 1))) {
      throw new Error(`플레이테스트 이벤트 ${index + 1}의 순서·시간·방을 확인하세요.`);
    }
    seenFirstEmber ||= kind === "first_ember";
    last = atMs;
    return { kind, atMs, room, value, afterDefeat };
  });
  return { schema, game, sessionId, buildGuid, capture, endedBy, durationMs, truncated, events: normalized };
}

export function summarizePlaytest({ events, schema: _schema, game: _game, ...report }: PlaytestReport) {
  const firstEmberMs = events.find(event => event.kind === "first_ember")?.atMs ?? null;
  const returns = events.filter(event => event.kind === "returned");
  return {
    ...report,
    firstEmberMs,
    firstReturnMs: returns[0]?.atMs ?? null,
    defeats: events.filter(event => event.kind === "defeat").length,
    ventHits: events.filter(event => event.kind === "vent_hit").length,
    retriesAfterDefeat: events.filter(event => event.afterDefeat).length,
    lastRoute: events.reduce((route, event) => event.kind === "route_chosen" ? event.value : route, ""),
  };
}
export type PlaytestSummary = ReturnType<typeof summarizePlaytest> & { cohortTest?: true };

export function summarizeBuildPacing(sessions: PlaytestSummary[], buildGuid: string) {
  const direct = sessions.filter(item => item.buildGuid === buildGuid && item.capture === "player" && !item.truncated && !item.cohortTest);
  return summarizeReturnTimes(direct);
}

export function summarizeReturnTimes(sessions: { firstReturnMs: number | null }[]) {
  const times = sessions.flatMap(item => item.firstReturnMs === null ? [] : [item.firstReturnMs]).sort((a, b) => a - b);
  const midpoint = Math.floor(times.length / 2);
  const median = times.length === 0 ? null : times.length % 2 ? times[midpoint] : (times[midpoint - 1] + times[midpoint]) / 2;
  return {
    direct: sessions.length, returned: times.length, unfinished: sessions.length - times.length, median,
    under: times.filter(ms => ms < 480_000).length,
    target: times.filter(ms => ms >= 480_000 && ms <= 720_000).length,
    over: times.filter(ms => ms > 720_000).length,
  };
}
