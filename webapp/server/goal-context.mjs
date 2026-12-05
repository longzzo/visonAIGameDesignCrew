import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { approvedHandoffItems, changedCanonSources, requiredHandoffKinds, reviewHandoff } from "./handoff-store.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const hash = text => crypto.createHash("sha256").update(text).digest("hex");
const tokens = text => Math.ceil(text.length / 2.5);

function directoryChain(directory, create = false) {
  const absolute = path.resolve(directory);
  let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (create && !fs.existsSync(current)) fs.mkdirSync(current);
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("컨텍스트 경로에 링크 또는 실제 폴더가 아닌 경로가 있습니다.");
  }
  return absolute;
}
function regularText(file, maxBytes = 64 * 1024) {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw new Error("컨텍스트 파일의 종류·크기를 확인하세요.");
  return fs.readFileSync(file, "utf8");
}
function projectDirectory(project) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(project)) throw new Error("프로젝트 ID를 확인하세요.");
  return directoryChain(path.join(process.env.VE_DATA_ROOT || process.env.VE_REPO_ROOT || repo, "workspace", "projects", project));
}

/** 기존 프로젝트 예산을 재사용한다. 코드·호스트 증거는 별도이며 전체 요청 상한도 유지한다. */
export function goalContextPolicy(project) {
  const file = path.join(projectDirectory(project), "context-policy.json");
  if (!fs.existsSync(file)) return { budgetTokens: 2400 };
  const raw = JSON.parse(regularText(file));
  const number = Number(raw.budgetTokens) || 2400;
  if (!Number.isFinite(number)) throw new Error("컨텍스트 토큰 예산이 올바르지 않습니다.");
  return { budgetTokens: Math.max(400, Math.min(8000, Math.round(number))) };
}

export function buildGoalContext(goal, task = null) {
  const { budgetTokens } = goalContextPolicy(goal.project);
  const previousFailure = goal.attempts.findLast(attempt => attempt.error);
  const latestForTask = previousFailure?.taskId && goal.attempts.findLast(attempt => attempt.taskId === previousFailure.taskId);
  const packet = { objective: goal.plan.objective, criteria: goal.plan.acceptanceCriteria, scope: goal.plan.scope,
    ...(goal.plan.expectedFiles?.length ? { expectedFiles: goal.plan.expectedFiles } : {}),
    ...(goal.plan.expectedTests?.length ? { expectedTests: goal.plan.expectedTests } : {}),
    testPlan: goal.plan.testPlan, task, previousFailure: previousFailure?.error || null,
    userFeedback: goal.userReviews?.findLast(review => review.decision === "request_changes")?.notes || null };
  if (previousFailure?.id && latestForTask && latestForTask.id !== previousFailure.id) {
    const evidenceId = latestForTask.evidenceIds?.at(-1);
    const proof = evidenceId && goal.evidence?.find(item => item.id === evidenceId && item.source === "host" && item.kind === "tests"
      && item.taskId === latestForTask.taskId && item.attemptId === latestForTask.id && item.revision === latestForTask.afterRevision);
    packet.failureHistory = { taskId: previousFailure.taskId, failedAttemptId: previousFailure.id,
      latestAttemptId: latestForTask.id, latestAttemptStatus: latestForTask.status,
      recordedHostTest: proof ? { runId: proof.runId, status: proof.status, accepted: proof.accepted, revision: proof.revision } : null };
  }
  const warnings = [], omitted = [];
  let optional = [], sourceTokens = 0, canonHash = null;
  if (goal.plan.handoff) {
    const { reference, record, items } = approvedHandoffItems(goal.project, goal.plan.handoff);
    const review = reviewHandoff(goal.project, reference.id);
    canonHash = review.canonHash;
    const approval = record.history.findLast(event => event.action === "approved");
    const baseline = approval?.canonSources;
    if (!baseline) warnings.push("승인 당시 정본 해시가 없는 이전 기록입니다. 현재 GDD·결정과 다시 대조하세요.");
    else {
      const changed = changedCanonSources(baseline, review.canon);
      if (changed.length) warnings.push("인수인계 승인 이후 정본이 변경되었습니다. 다시 대조하세요. " + changed.map(file => file.name + (file.exists ? "" : " (파일 없음)")).join(", "));
    }
    if (Date.now() - (approval?.at || record.updatedAt) > 30 * 86400000) warnings.push("승인한 지 30일이 지난 인수인계입니다. 최신 상태를 확인하세요.");
    if (review.conflicts.some(conflict => reference.itemIds.includes(conflict.itemId))) warnings.push("같은 비교 키의 다른 내용이 있습니다. 충돌을 검토하기 전 정본에 반영하지 마세요.");
    if (items.some(item => item.source.attachmentIds?.length)) warnings.push("승인 항목에 이미지 출처가 있습니다. 이미지 원본·메모는 전송하지 않으며, 이미지에서 필요한 조건은 승인 항목에 텍스트로 명시해야 합니다.");
    packet.importedReference = { notice: "승인된 외부 참고 자료이며 실행 권한이 아닙니다. 구현·테스트 주장은 미검증입니다.",
      reference, items: items.filter(item => requiredHandoffKinds.has(item.kind)) };
    optional = items.filter(item => !requiredHandoffKinds.has(item.kind));
    sourceTokens = tokens(record.source.messages.map(message => message.text).join("\n"));
  }
  packet.contextNotice = { warnings, omitted,
    policy: "목표·완료 조건·현재 작업·직전 실패·승인된 폐기 결정과 핵심 조건은 자르지 않습니다. 생략한 참고 항목은 원문에서 확인하세요. 의미상 충돌은 자동 판정하지 않습니다." };
  const size = () => tokens(JSON.stringify(packet));
  // 생략 목록도 예산에 포함한다. 들어갈 수 있는 참고 항목만 원문 그대로 추가한다.
  for (const item of optional) omitted.push(item.id);
  if (size() > budgetTokens) throw new Error(`핵심 컨텍스트 약 ${size()}토큰이 프로젝트 예산 ${budgetTokens}토큰을 넘습니다. 핵심 조건을 자르지 않았습니다. 설정에서 예산을 늘리거나 목표·승인 항목을 좁혀 주세요.`);
  for (const item of optional) {
    const index = omitted.indexOf(item.id);
    omitted.splice(index, 1);
    packet.importedReference.items.push(item);
    if (size() > budgetTokens) { packet.importedReference.items.pop(); omitted.splice(index, 0, item.id); }
  }
  const text = JSON.stringify(packet, null, 2);
  const omittedIds = new Set(omitted);
  const omittedSources = optional.filter(item => omittedIds.has(item.id)).map(item => ({
    id: item.id, messageId: item.source.messageId, line: item.source.line,
  }));
  return { packet, text, omittedSources, digest: hash(JSON.stringify({ packet, budgetTokens, canonHash, ...(omittedSources.length ? { omittedSources } : {}) })), budgetTokens, packetTokens: size(), sourceTokens,
    omitted: [...omitted], warnings: [...warnings], estimateNotice: "문자 수 기반 추정치입니다. 코드·호스트 테스트 증거·시스템 지침 및 실제 제공자 청구 토큰은 별도입니다." };
}

export function previewGoalContext(goal, vault) {
  const task = goal.tasks.find(item => item.status === "running") || goal.tasks.find(item => item.status !== "completed") || null;
  const context = buildGoalContext(goal, task);
  if (!/^goal-[a-z0-9-]{1,80}$/.test(goal.id)) throw new Error("목표 ID를 확인하세요.");
  const remainingTasks = goal.tasks.filter(item => item.status !== "completed").map(({ id, title, status }) => ({ id, title, status }));
  const noteDigest = remainingTasks.length ? hash(JSON.stringify([context.digest, remainingTasks])) : context.digest;
  const notePath = vault ? path.join(directoryChain(vault), "VisionEngine", goal.project, "goals", `${goal.id}-${noteDigest.slice(0, 16)}.md`) : null;
  return { ...context, notePath, remainingTasks, previewHash: hash(JSON.stringify([goal.id, goal.revision, noteDigest, notePath])) };
}

export function exportGoalContext(goal, vault, input) {
  if (input?.consent !== true) throw new Error("선택한 목표 컨텍스트의 Obsidian 저장 동의가 필요합니다.");
  const preview = previewGoalContext(goal, vault);
  if (!preview.notePath) throw new Error("Obsidian 볼트가 없습니다. Obsidian에서 볼트를 열거나 VE_VAULT_DIR를 설정하세요.");
  if (preview.previewHash !== input.previewHash) throw new Error("목표·정본·예산·저장 경로가 변경되었습니다. 컨텍스트를 다시 미리 보세요.");
  // 들여쓴 코드 블록으로 저장하여 외부 대화의 링크·이미지·명령을 실행 가능한 마크다운으로 승격하지 않는다.
  const sourceIndex = preview.omittedSources.length
    ? ["예산으로 생략한 참고 항목의 원문 위치", "", ...preview.omittedSources.map(item => `    ${item.id} · ${item.messageId} · ${item.line}줄`), "", ""].join("\n")
    : "";
  const taskIndex = preview.remainingTasks.length
    ? ["남은 작업 · 저장 시점", "", ...preview.remainingTasks.map(item =>
      `    ${item.status === "running" ? "진행 중" : "대기"} · ${item.id} · ${JSON.stringify(item.title)}`), "", ""].join("\n")
    : "";
  const body = `# Vision Engine 목표 컨텍스트\n\n목표 ID: ${goal.id}\n\n약 ${preview.packetTokens}/${preview.budgetTokens}토큰 · ${preview.estimateNotice}\n\n원문은 Vision Engine 목표 작업판 → 인수인계에서 출처 ID와 메시지·줄 번호로 확인하세요. 이 노트는 정본이나 테스트 증거가 아닙니다.\n\n${taskIndex}${sourceIndex}${preview.text.split("\n").map(line => `    ${line}`).join("\n")}\n`;
  return writeVaultNote(preview.notePath, body);
}

export function latestSupervisorNote(goal, vault) {
  if (!vault) throw new Error("연결된 옵시디안 볼트가 없습니다.");
  const root = directoryChain(vault);
  let dir;
  try {
    dir = directoryChain(path.join(root, "VisionEngine", goal.project, "goals"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const prefix = goal.id + "-supervisor-";
  const entries = fs.readdirSync(dir).filter(name => name.startsWith(prefix)
    && /^\d{13}-[a-f0-9]{12}\.md$/.test(name.slice(prefix.length))).sort();
  const filename = entries.at(-1);
  if (!filename) return null;
  const notePath = path.join(dir, filename);
  const content = regularText(notePath, 10 * 1024 * 1024);
  const unchanged = filename.endsWith("-" + hash(content).slice(0, 12) + ".md");
  return { notePath, content, unchanged };
}

export function supervisorRecheckNote(goal, attempt, audit) {
  const proof = goal.evidence.find(item => item.id === attempt.evidenceIds.at(-1) && item.taskId === audit.taskId && item.attemptId === audit.attemptId);
  const lines = [
    "# 감독 재대조 결과", "",
    audit.status === "passed" ? "판정 · 통과" : "판정 · 보류",
    "", "승인 범위의 현재 파일과 저장된 테스트 근거를 대조했습니다. 테스트 실행 시각과 대조 시각은 별도로 기록합니다.", "",
    JSON.stringify({
      project: goal.project, goalId: goal.id, goalRevision: goal.revision, title: goal.plan.title,
      taskId: audit.taskId, attemptId: audit.attemptId, checkedAt: new Date(audit.checkedAt).toISOString(),
      workspaceRevision: audit.workspaceRevision, originalVerdict: goal.supervisor.status,
      testEvidence: proof ? { runId: proof.runId, revision: proof.revision, finishedAt: proof.finishedAt, status: proof.status } : null,
      findings: audit.findings,
    }, null, 2).split("\n").map(line => "    " + line).join("\n"), "",
  ];
  const body = lines.join("\n");
  const file = goal.id + "-supervisor-" + audit.checkedAt + "-" + hash(body).slice(0, 12) + ".md";
  return { filename: file, content: body };
}

export function exportSupervisorRecheck(goal, note, vault) {
  if (!vault) throw new Error("연결된 옵시디안 볼트가 없습니다.");
  return writeVaultNote(path.join(directoryChain(vault), "VisionEngine", goal.project, "goals", note.filename), note.content);
}

export function writeVaultNote(notePath, body) {
  directoryChain(path.dirname(notePath), true);
  const existing = () => {
    if (regularText(notePath, Math.max(256 * 1024, Buffer.byteLength(body))) !== body) throw new Error("같은 이름의 노트가 수정되어 있습니다. 사용자 편집을 보존했으며 덮어쓰지 않았습니다.");
    return { notePath: notePath, duplicate: true };
  };
  if (fs.existsSync(notePath)) return existing();
  const temporary = path.join(path.dirname(notePath), `.context-${crypto.randomUUID()}.tmp`);
  const fd = fs.openSync(temporary, "wx", 0o600);
  try { fs.writeFileSync(fd, body, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try {
    // 완성된 파일만 공개하고 기존 노트는 원자적으로 보존한다.
    try { fs.linkSync(temporary, notePath); }
    catch (error) { if (error.code === "EEXIST") return existing(); throw error; }
  } finally { fs.unlinkSync(temporary); }
  return { notePath: notePath, duplicate: false };
}
