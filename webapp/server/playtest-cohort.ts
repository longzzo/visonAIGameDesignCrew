import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isPlaytestId, summarizePlaytest, type PlaytestReport } from "../shared/playtest-report.ts";
import { cohortResults, firstReturnLabel, PLAYTEST_COHORT_SIZE, type PlaytestCohort, type PlaytestCohortMode, type RetryObservation } from "../shared/playtest-cohort.ts";
import { PlaytestFeedbackError, savePlaytestJson } from "./playtest-feedback.ts";

const codePattern = /^[A-Z0-9][A-Z0-9-]{1,15}$/;
const observationLimit = 12;
const retryLabels: Record<RetryObservation, string> = { voluntary: "자발 재도전", no_voluntary: "자발 재도전 없음", unobserved: "미관찰" };
const validRetry = (value: unknown): value is RetryObservation => typeof value === "string" && Object.prototype.hasOwnProperty.call(retryLabels, value);
const cohortFile = (folder: string, build: string, mode: PlaytestCohortMode) => path.join(folder, `${build}.cohort.${mode}.json`);
const sha = (report: PlaytestReport) => crypto.createHash("sha256").update(JSON.stringify(report)).digest("hex");
const error = (status: number, message: string): never => { throw new PlaytestFeedbackError(status, message); };
function hasRecordedRetry(report: PlaytestReport) {
  const defeat = report.events.findIndex(item => item.kind === "defeat");
  return defeat >= 0 && report.events.slice(defeat + 1).some(item => item.afterDefeat);
}

function text(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\0\uFFFD]/.test(value)) return error(400, "관찰자 별칭과 관찰 내용을 확인하세요.");
  return value.trim();
}

export function loadPlaytestCohort(folder: string, buildGuid: string, mode: PlaytestCohortMode, load: (id: string) => PlaytestReport): PlaytestCohort {
  const file = cohortFile(folder, buildGuid, mode);
  if (!fs.existsSync(file)) return { schema: 1, revision: 0, mode, buildGuid, participants: [] };
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024) throw new Error();
    const cohort = JSON.parse(fs.readFileSync(file, "utf8")) as PlaytestCohort;
    if (cohort.schema !== 1 || cohort.mode !== mode || cohort.buildGuid !== buildGuid || !Array.isArray(cohort.participants)
      || cohort.participants.length > PLAYTEST_COHORT_SIZE || !Number.isSafeInteger(cohort.revision)) throw new Error();
    const codes = new Set<string>(), sessions = new Set<string>();
    for (const row of cohort.participants) {
      if (!codePattern.test(row.code) || codes.has(row.code) || !isPlaytestId(row.sessionId) || sessions.has(row.sessionId)
        || !Array.isArray(row.observations) || !row.observations.length || row.observations.length > observationLimit) throw new Error();
      const report = load(row.sessionId);
      const result = summarizePlaytest(report);
      row.firstReturnMs = result.firstReturnMs;
      if (report.buildGuid !== buildGuid || report.capture !== "player" || report.truncated || row.sessionSha256 !== sha(report)
        || result.firstEmberMs !== row.firstEmberMs || result.durationMs !== row.durationMs) throw new Error();
      for (const item of row.observations) {
        if (!validRetry(item.retry) || item.retry === "voluntary" && !hasRecordedRetry(report) || !Number.isSafeInteger(item.at)) throw new Error();
        text(item.observer, 48);
        text(item.note, 800);
      }
      codes.add(row.code);
      sessions.add(row.sessionId);
    }
    if (cohort.revision !== cohort.participants.reduce((total, row) => total + row.observations.length, 0)) throw new Error();
    return cohort;
  } catch {
    return error(409, "외부 플레이 관찰 기록과 플레이 JSON을 대조할 수 없습니다.");
  }
}

export function savePlaytestCohortObservation(folder: string, cohort: PlaytestCohort, input: unknown, load: (id: string) => PlaytestReport) {
  const { action, revision, sessionId, code: rawCode, observer, retry, note, firstTime, consent } = (input ?? {}) as Record<string, unknown>;
  const code = typeof rawCode === "string" ? rawCode.trim().toUpperCase() : "";
  if (!codePattern.test(code) || !isPlaytestId(sessionId) || !validRetry(retry) || action !== "add" && action !== "amend") {
    return error(400, "참가 코드, 플레이 세션과 재도전 관찰을 확인하세요.");
  }
  if (action === "add" && (firstTime !== true || consent !== true)) return error(400, "처음 플레이했고 기록 사용에 동의했는지 확인하세요.");
  const report = load(sessionId);
  if (report.buildGuid !== cohort.buildGuid || report.capture !== "player" || report.truncated) {
    return error(409, "이 빌드에서 직접 플레이한 온전한 세션을 선택하세요.");
  }
  const summary = summarizePlaytest(report);
  if (retry === "voluntary" && !hasRecordedRetry(report)) return error(409, "패배 뒤 다시 시작한 이벤트가 있는 세션을 연결하세요.");
  const observation = { observer: text(observer, 48), retry, note: text(note, 800) };
  const existing = cohort.participants.find(row => row.code === code);
  if (existing && existing.sessionId === sessionId) {
    const latest = existing.observations.at(-1)!;
    if (latest.observer === observation.observer && latest.retry === observation.retry && latest.note === observation.note) {
      return { cohort, duplicate: true };
    }
  }
  if (revision !== cohort.revision) return error(409, "다른 관찰이 저장됐습니다. 현재 기록을 새로 읽으세요.");
  const entry = { ...observation, at: Date.now() };
  let participants;
  if (action === "amend") {
    if (!existing || existing.sessionId !== sessionId) return error(409, "편집할 참가자와 같은 세션을 선택하세요.");
    if (existing.observations.length >= observationLimit) return error(409, "이 참가자의 관찰 이력이 저장 한도에 도달했습니다.");
    participants = cohort.participants.map(row => row === existing ? { ...row, observations: [...row.observations, entry] } : row);
  } else {
    if (existing || cohort.participants.some(row => row.sessionId === sessionId)) return error(409, "이미 이 회차에 연결된 참가 코드 또는 세션입니다.");
    if (cohort.participants.length >= PLAYTEST_COHORT_SIZE) return error(409, "이 빌드의 참가자 5명이 기록돼 있습니다.");
    const otherMode = cohort.mode === "test" ? "outside" : "test";
    if (loadPlaytestCohort(folder, cohort.buildGuid, otherMode, load).participants.some(row => row.sessionId === sessionId)) {
      return error(409, "다른 기록 유형에 이미 연결한 세션입니다.");
    }
    if (cohort.mode === "outside") {
      for (const name of fs.readdirSync(folder)) {
        const match = /^([a-f0-9]{32})\.cohort\.outside\.json$/.exec(name);
        if (match && match[1] !== cohort.buildGuid && loadPlaytestCohort(folder, match[1], "outside", load).participants.some(row => row.code === code)) {
          return error(409, "이전 빌드에서 사용한 참가 코드입니다. 이번 빌드를 처음 보는 참가자를 기록하세요.");
        }
      }
    }
    participants = [...cohort.participants, { code, sessionId, sessionSha256: sha(report), firstEmberMs: summary.firstEmberMs,
      firstReturnMs: summary.firstReturnMs, durationMs: summary.durationMs, observations: [entry] }];
  }
  const updated = { ...cohort, revision: cohort.revision + 1, participants };
  savePlaytestJson(cohortFile(folder, cohort.buildGuid, cohort.mode), updated);
  return { cohort: updated, duplicate: false };
}

const plain = (value: string) => value.replace(/[<>&\[\]`*_\\]/g, "\\$&").replace(/\s+/g, " ");
export function playtestCohortMarkdown(cohort: PlaytestCohort) {
  const result = cohortResults(cohort);
  const rows = ["# 《잔불지기》 외부 플레이 관찰", "",
    cohort.mode === "test" ? "**기능 시험 기록**" : "**외부 참가자 담당자 기록**", "", `빌드 GUID · ${cohort.buildGuid}`, "",
    `- 참가 기록 ${result.collected}/5명 · 개정 ${cohort.revision}`, `- 2분 이내 첫 불씨 ${result.emberSuccess}명 (목표 4명) · 미관찰 ${result.emberUnknown}명 · ${result.emberStatus}`,
    `- 패배 후 자발 재도전 ${result.retrySuccess}명 (목표 3명) · 미관찰 ${result.retryUnknown}명 · ${result.retryStatus}`,
    "- " + firstReturnLabel(result.pacing),
    "- 시간은 게임 활성 시간이다. 자발 재도전은 패배 뒤의 재시작 이벤트와 관찰자 판단으로 기록한다."];
  for (const participant of cohort.participants) {
    rows.push("", `## ${participant.code}`, `- 세션 ${participant.sessionId} · SHA-256 ${participant.sessionSha256}`,
      `- 첫 불씨 ${participant.firstEmberMs === null ? "기록 없음" : (participant.firstEmberMs / 1000).toFixed(3) + "초"}`);
    for (const observation of participant.observations) {
      rows.push(`- ${new Date(observation.at).toISOString()} · ${plain(observation.observer)} · ${retryLabels[observation.retry]}`, `  ${plain(observation.note)}`);
    }
  }
  return rows.join("\n") + "\n";
}
