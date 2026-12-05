import { summarizeReturnTimes } from "./playtest-report.ts";

export const PLAYTEST_COHORT_SIZE = 5;
export const PLAYTEST_EMBER_TARGET_MS = 120_000;

export type PlaytestCohortMode = "outside" | "test";
export type RetryObservation = "voluntary" | "no_voluntary" | "unobserved";
export type PlaytestCohortObservation = {
  observer: string;
  retry: RetryObservation;
  note: string;
  at: number;
};
export type PlaytestCohortParticipant = {
  code: string;
  sessionId: string;
  sessionSha256: string;
  firstEmberMs: number | null;
  firstReturnMs: number | null;
  durationMs: number;
  observations: PlaytestCohortObservation[];
};
export type PlaytestCohort = {
  schema: 1;
  revision: number;
  mode: PlaytestCohortMode;
  buildGuid: string;
  participants: PlaytestCohortParticipant[];
};

export function cohortResults(cohort: PlaytestCohort) {
  const collected = cohort.participants.length;
  const emberSuccess = cohort.participants.filter(row => row.firstEmberMs !== null && row.firstEmberMs <= PLAYTEST_EMBER_TARGET_MS).length;
  const emberUnknown = cohort.participants.filter(row => row.firstEmberMs === null && row.durationMs < PLAYTEST_EMBER_TARGET_MS).length;
  const retrySuccess = cohort.participants.filter(row => row.observations.at(-1)?.retry === "voluntary").length;
  const retryUnknown = cohort.participants.filter(row => row.observations.at(-1)?.retry === "unobserved").length;
  const status = (positive: number, unknown: number, target: number) => {
    if (collected < PLAYTEST_COHORT_SIZE) return "수집 중";
    if (positive >= target) return "충족";
    return positive + unknown >= target ? "관찰 확인 대기" : "미달";
  };
  return { collected, emberSuccess, emberUnknown, retrySuccess, retryUnknown, pacing: summarizeReturnTimes(cohort.participants),
    emberStatus: status(emberSuccess, emberUnknown, 4), retryStatus: status(retrySuccess, retryUnknown, 3) };
}

export function firstReturnLabel(pacing: ReturnType<typeof summarizeReturnTimes>) {
  return `첫 귀환 · 8분 미만 ${pacing.under}명 · 8~12분 ${pacing.target}명 · 12분 초과 ${pacing.over}명 · 귀환 기록 없음 ${pacing.unfinished}명`;
}

export function outsidePlaytestLabel(results: ReturnType<typeof cohortResults> | null) {
  if (!results) return "외부 참가자 관찰 자료 확인 필요";
  return `외부 참가자 ${results.collected}/${PLAYTEST_COHORT_SIZE}명 · 2분 내 첫 불씨 ${results.emberSuccess}명 (${results.emberStatus}) · 자발 재도전 ${results.retrySuccess}명 (${results.retryStatus}) · ${firstReturnLabel(results.pacing)}`;
}
