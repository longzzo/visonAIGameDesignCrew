// AI의 의견과 호스트가 확인한 참조를 분리한다. 참조 존재는 의미상 충족의 증명이 아니다.
import { testClaims } from "./goal-supervisor.mjs";
const text = (value, label, max = 4000) => {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`${label}이 비었거나 형식·길이가 올바르지 않습니다.`);
  return value.trim();
};
const list = (value, label, max = 100) => {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${label} 목록을 확인하세요.`);
  return value;
};

export function reviewCriteria(goal, task) {
  const all = goal.plan.acceptanceCriteria.map((_, index) => index);
  const last = goal.tasks.every(item => item.id === task.id || item.status === "completed");
  const required = last ? all : task.criteria;
  if (!required?.length || required.some(index => !Number.isInteger(index) || !all.includes(index))) throw new Error("검토할 완료 조건이 없습니다.");
  return [...new Set(required)];
}

function files(value, snapshot) {
  return [...new Set(list(value, "근거 파일", 30))].map(file => {
    const found = snapshot.files.find(item => item.path === file);
    if (!found || !found.sha256) throw new Error("검토 근거 파일이 승인된 현재 스냅샷에 없습니다.");
    return { path: found.path, sha256: found.sha256 };
  });
}

export function normalizeRequirements(raw, required, snapshot, evidence) {
  const summary = text(raw?.summary, "요구사항 검토 설명");
  const rows = list(raw?.criteria, "완료 조건");
  if (rows.length !== required.length || new Set(rows.map(row => row?.criterion)).size !== required.length) throw new Error("요구사항 검토에서 완료 조건이 누락·중복되었습니다.");
  const criteria = rows.map(row => {
    if (!required.includes(row?.criterion) || !["met", "unmet", "unknown"].includes(row.status)) throw new Error("요구사항 검토의 조건 번호·판정을 확인하세요.");
    const reason = text(row.reason, "조건별 검토 근거", 2000);
    const references = files(row.files, snapshot);
    const testRunIds = [...new Set(list(row.testRunIds, "테스트 출처", 10))];
    if (testRunIds.some(id => id !== evidence.runId)) throw new Error("검토에서 현재 호스트 테스트 외의 실행을 인용했습니다.");
    if (row.status === "met" && !references.length && !testRunIds.length) throw new Error("충족 판정에는 현재 파일 또는 호스트 테스트 참조가 필요합니다.");
    return { criterion: row.criterion, status: row.status, reason, files: references, testRunIds };
  }).sort((a, b) => a.criterion - b.criterion);
  const claimedTests = testClaims(raw.claimedTests);
  return { status: criteria.every(row => row.status === "met") ? "passed" : "failed", summary, criteria, ...(claimedTests.length ? { claimedTests } : {}) };
}

export function normalizeQuality(raw, snapshot) {
  if (!["accepted", "changes_requested"].includes(raw?.verdict)) throw new Error("코드 품질 검토 판정을 확인하세요.");
  const summary = text(raw.summary, "코드 품질 검토 설명");
  const findings = list(raw.findings, "코드 품질 지적", 30).map(row => {
    if (!["blocking", "note"].includes(row?.severity)) throw new Error("코드 품질 지적의 심각도를 확인하세요.");
    return { severity: row.severity, reason: text(row.reason, "코드 품질 근거", 2000), files: files(row.files, snapshot) };
  });
  const claimedTests = testClaims(raw.claimedTests);
  return { status: raw.verdict === "accepted" && !findings.some(row => row.severity === "blocking") ? "passed" : "failed", summary, findings, ...(claimedTests.length ? { claimedTests } : {}) };
}

/** 저장된 두 단계 결과도 현재 목표·테스트·조건과 다시 대조한다. */
export function stagedReviewPassed(review, { revision, runId, criteria } = {}) {
  if (review?.protocol !== "staged-v1" || review.verdict !== "accepted" || review.requirements?.status !== "passed" || review.quality?.status !== "passed") return false;
  const binding = review.binding;
  if (!binding || binding.workspaceRevision !== revision || binding.runId !== runId || !Array.isArray(criteria) || !criteria.length) return false;
  const required = binding.requiredCriteria, rows = review.requirements.criteria;
  if (!Array.isArray(required) || required.length !== criteria.length || new Set(required).size !== criteria.length || !criteria.every(index => required.includes(index))
    || !Array.isArray(rows) || rows.length !== criteria.length || new Set(rows.map(row => row?.criterion)).size !== criteria.length) return false;
  try {
    text(review.summary, "검토", 8000); text(review.requirements.summary, "요구사항"); text(review.quality.summary, "코드 품질");
    if (!rows.every(row => criteria.includes(row.criterion) && row.status === "met" && text(row.reason, "근거", 2000)
      && Array.isArray(row.files) && Array.isArray(row.testRunIds) && (row.files.length || row.testRunIds.length)
      && row.files.every(file => typeof file?.path === "string" && /^[a-f0-9]{64}$/.test(file.sha256))
      && row.testRunIds.every(id => id === runId))) return false;
    return Array.isArray(review.quality.findings) && review.quality.findings.every(row => row?.severity === "note" && text(row.reason, "근거", 2000));
  } catch { return false; }
}
