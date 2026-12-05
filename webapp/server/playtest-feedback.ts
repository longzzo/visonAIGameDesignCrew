import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  playtestEventDescription, PLAYTEST_FEEDBACK_CATEGORIES, PLAYTEST_MAX_BYTES, summarizeBuildPacing,
  type PlaytestFeedback, type PlaytestFeedbackCategory, type PlaytestReport, type PlaytestSummary,
} from "../shared/playtest-report.ts";

const noteLimit = 100;
const validFeedbackId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type FeedbackInput = Omit<PlaytestFeedback, "recordedAt">;
export class PlaytestFeedbackError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function text(value: unknown, limit: number) {
  if (typeof value !== "string" || !value.trim() || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uFFFD]/.test(value)) {
    throw new PlaytestFeedbackError(400, "기록자와 관찰 내용을 확인하세요.");
  }
  return value.trim();
}

function normalizeFeedback(input: unknown, report: PlaytestReport): FeedbackInput {
  const { id, observer, category, note, eventIndex } = (input ?? {}) as Partial<FeedbackInput>;
  if (typeof id !== "string" || !validFeedbackId.test(id)
    || typeof category !== "string" || !Object.prototype.hasOwnProperty.call(PLAYTEST_FEEDBACK_CATEGORIES, category)
    || (eventIndex !== null && (typeof eventIndex !== "number" || !Number.isInteger(eventIndex) || eventIndex < 0 || eventIndex >= report.events.length))) {
    throw new PlaytestFeedbackError(400, "플레이테스트 의견의 분류와 연결할 이벤트를 확인하세요.");
  }
  return { id, observer: text(observer, 48), category: category as PlaytestFeedbackCategory, note: text(note, 1200), eventIndex };
}
const feedbackFile = (folder: string, report: PlaytestReport) => path.join(folder, report.sessionId + ".feedback.json");
const reportHash = (report: PlaytestReport) => crypto.createHash("sha256").update(JSON.stringify(report)).digest("hex");

export function savePlaytestJson(target: string, value: unknown) {
  const temporary = target + "." + crypto.randomUUID() + ".tmp";
  try {
    const fd = fs.openSync(temporary, "wx");
    try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temporary, target);
  } finally { fs.rmSync(temporary, { force: true }); }
}

export function readPlaytestFeedback(folder: string, report: PlaytestReport): PlaytestFeedback[] {
  const file = feedbackFile(folder, report);
  if (!fs.existsSync(file)) return [];
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > 2 * PLAYTEST_MAX_BYTES) throw new Error();
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    if (record.schema !== 1 || record.reportSha256 !== reportHash(report) || !Array.isArray(record.notes) || record.notes.length > noteLimit) {
      throw new Error();
    }
    const seen = new Set<string>();
    return record.notes.map((entry: PlaytestFeedback) => {
      const item = normalizeFeedback(entry, report);
      if (!Number.isSafeInteger(entry.recordedAt) || entry.recordedAt <= 0 || seen.has(item.id)) throw new Error();
      seen.add(item.id);
      return { ...item, recordedAt: entry.recordedAt };
    });
  } catch {
    throw new PlaytestFeedbackError(409, "의견 저장 파일이 플레이 기록과 일치하지 않습니다.");
  }
}

export function appendPlaytestFeedback(folder: string, report: PlaytestReport, input: unknown) {
  if (report.capture !== "player") throw new PlaytestFeedbackError(409, "직접 플레이 세션을 선택해 의견을 남기세요.");
  const value = normalizeFeedback(input, report);
  const notes = readPlaytestFeedback(folder, report);
  const saved = notes.find(entry => entry.id === value.id);
  if (saved) {
    const { recordedAt: _recordedAt, ...previous } = saved;
    if (JSON.stringify(previous) !== JSON.stringify(value)) throw new PlaytestFeedbackError(409, "같은 의견 ID에 다른 내용이 있습니다.");
    return { duplicate: true, feedback: notes };
  }
  if (notes.length >= noteLimit) throw new PlaytestFeedbackError(409, "한 세션의 의견은 100개까지 보관할 수 있습니다.");
  notes.push({ ...value, recordedAt: Date.now() });
  savePlaytestJson(feedbackFile(folder, report), { schema: 1, reportSha256: reportHash(report), notes });
  return { duplicate: false, feedback: notes };
}

function duration(ms: number) { return Math.floor(ms / 60_000) + "분 " + Math.floor(ms / 1000) % 60 + "초"; }
const plain = (value: string) => value.replace(/[<>&\[\]`*_\\]/g, "\\$&").replace(/[\s]+/g, " ");

export function renderPlaytestBuildReview(build: string, summaries: PlaytestSummary[], load: (id: string) => PlaytestReport, folder: string) {
  const pacing = summarizeBuildPacing(summaries, build);
  const rows = ["# 《잔불지기》 팀 플레이 검토", "", "빌드 GUID · " + build, "",
    "- 직접 플레이 세션 " + pacing.direct + "건 · 첫 귀환 " + pacing.returned + "건 · 귀환 기록 없음 " + pacing.unfinished + "건",
    "- 시작부터 첫 귀환까지 8분 미만 " + pacing.under + "건 · 8~12분 " + pacing.target + "건 · 12분 초과 " + pacing.over + "건",
    "- 첫 귀환 시간 중앙값 · " + (pacing.median === null ? "기록 없음" : duration(pacing.median)), "",
    "시간 집계에서 자동 검증과 일부 이벤트만 저장된 세션은 제외했습니다.",
  ];
  for (const session of summaries.filter(item => item.buildGuid === build && item.capture === "player" && !item.cohortTest)) {
    rows.push("", "## 세션 " + session.sessionId, "",
      session.truncated ? "일부 이벤트만 저장됨" : session.firstReturnMs === null ? "귀환 기록 없음" : "첫 귀환 · " + duration(session.firstReturnMs));
    try {
      const report = load(session.sessionId);
      for (const entry of readPlaytestFeedback(folder, report)) {
        const event = entry.eventIndex === null ? null : report.events[entry.eventIndex];
        rows.push("", "- " + PLAYTEST_FEEDBACK_CATEGORIES[entry.category] + " · " + plain(entry.observer)
          + (event ? " · " + playtestEventDescription(event) + " · 이벤트 " + (entry.eventIndex! + 1) : ""),
          "  " + plain(entry.note));
      }
    } catch { rows.push("", "이 세션의 의견 기록을 다시 확인하세요."); }
  }
  return rows.join("\n") + "\n";
}
