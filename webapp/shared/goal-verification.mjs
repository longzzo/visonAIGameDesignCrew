/** 모델의 문장이 아니라 신뢰한 호스트 검증 어댑터의 결과만 받는다. */
export function verificationPassed(evidence, revision, startedAfter = 0) {
  const counts = evidence?.tests;
  return evidence?.source === "host" && evidence?.kind === "tests" && evidence?.coverage === "goal" && evidence?.status === "passed"
    && evidence?.revision === revision && evidence?.compileStatus === "passed"
    && typeof evidence.runId === "string" && !!evidence.runId
    && Number.isFinite(evidence.startedAt) && evidence.startedAt >= startedAfter
    && Number.isFinite(evidence.finishedAt) && evidence.finishedAt >= evidence.startedAt && evidence.finishedAt <= Date.now()
    && !!counts && [counts.total, counts.passed, counts.failed, counts.skipped].every(value => Number.isSafeInteger(value) && value >= 0)
    && counts.total > 0 && counts.passed > 0 && counts.failed === 0 && counts.total === counts.passed + counts.failed + counts.skipped;
}
