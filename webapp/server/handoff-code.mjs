import { approvedHandoffItems } from "./handoff-store.mjs";
import { snapshotGoalWorkspace, safeRelativeFile, inGoalScope } from "./goal-workspace.mjs";

/** 로컬 읽기 전용 대조. 파일 존재·문자열 일치는 구현 완료나 테스트 통과가 아니다. */
export function compareGoalHandoff(goal, checks = []) {
  if (!goal.plan.handoff) throw new Error("연결된 인수인계가 없습니다.");
  const { reference, items } = approvedHandoffItems(goal.project, goal.plan.handoff);
  if (!Array.isArray(checks) || checks.length > 100) throw new Error("대조 항목은 100개 이하여야 합니다.");
  const normalized = checks.map(check => {
    if (!items.some(item => item.id === check?.itemId)) throw new Error("승인된 인수인계 항목만 대조할 수 있습니다.");
    const file = safeRelativeFile(check.path);
    if (!inGoalScope(file, goal.plan.scope)) throw new Error("목표 범위 밖 파일은 대조하지 않습니다.");
    if (check.excerpt !== undefined && (typeof check.excerpt !== "string" || !check.excerpt.trim() || check.excerpt.length > 2000)) throw new Error("대조할 문자열은 1~2000자여야 합니다.");
    return { itemId: check.itemId, path: file, ...(check.excerpt ? { excerpt: check.excerpt } : {}) };
  });
  const snapshot = snapshotGoalWorkspace(goal.plan, { includeText: true });
  const facts = normalized.map(check => {
    const file = snapshot.files.find(file => file.path.toLowerCase() === check.path.toLowerCase());
    const searchable = Boolean(check.excerpt) && typeof file?.text === "string";
    const offset = searchable ? file.text.indexOf(check.excerpt) : -1;
    const matchLine = offset < 0 ? null : file.text.slice(0, offset).split(/\r\n|[\r\n]/).length;
    return { ...check, path: file?.path ?? check.path, fileExists: !!file, sha256: file?.sha256 || null,
      excerptMatches: searchable ? offset >= 0 : null, matchLine,
      claimStatus: "unverified", explanation: "현재 파일 존재·문자열만 대조했습니다. 변경 이력·동작·테스트 성공은 검증하지 않았습니다." };
  });
  let remaining = 16000;
  const files = snapshot.files.map(file => {
    const text = file.text === undefined ? undefined : file.text.slice(0, Math.max(0, Math.min(4000, remaining)));
    remaining -= text?.length || 0;
    return { path: file.path, sha256: file.sha256, bytes: file.bytes, text, truncated: file.text === undefined || text.length < file.text.length };
  });
  return { reference, checkedAt: snapshot.capturedAt, workspaceRevision: snapshot.revision, workdir: snapshot.workdir,
    claims: items, facts, files, notice: "로컬 코드 대조입니다. 원문 주장은 미검증이며 코드 내용 미리보기는 파일당 4,000자·전체 16,000자로 제한됩니다. 전체 파일 해시는 보존합니다." };
}
