import executionPolicy from "../../config/execution-policy.json" with { type: "json" };
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { snapshotGoalWorkspace, inGoalScope } from "./goal-workspace.mjs";
import { processIsAlive } from "./workspace-lease.mjs";
import { normalizeHandoffReference, approvedHandoffItems } from "./handoff-store.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const safeId = value => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
const root = () => path.resolve(process.env.VE_DATA_ROOT || process.env.VE_REPO_ROOT || repo);
const fail = (message, code = "INVALID_GOAL") => { throw Object.assign(new Error(message), { code }); };

function realDirectory(dir) {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail("목표 저장 경로는 실제 폴더여야 합니다.");
  return dir;
}

function goalDirectory(project, create = false) {
  if (!safeId(project)) fail("잘못된 프로젝트 ID입니다.");
  // 이미 존재하는 프로젝트만 사용한다. 링크를 따라 다른 프로젝트에 쓰지 않는다.
  let dir = realDirectory(root());
  for (const part of ["workspace", "projects", project]) dir = realDirectory(path.join(dir, part));
  if (!fs.statSync(path.join(dir, "project.json")).isFile()) fail("프로젝트 정보가 없습니다.");
  dir = path.join(dir, "goals");
  if (create && !fs.existsSync(dir)) fs.mkdirSync(dir);
  return fs.existsSync(dir) ? realDirectory(dir) : dir;
}

function goalFile(project, id) {
  if (!safeId(id) || !id.startsWith("goal-")) fail("잘못된 목표 ID입니다.");
  const file = path.join(goalDirectory(project), `${id}.json`);
  if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) fail("목표 파일 경로가 올바르지 않습니다.");
  return file;
}

function text(value, label, max = 4000) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) fail(`${label} 내용을 확인하세요.`);
  return value.trim();
}

function lines(value, label, max = 100) {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) fail(`${label} 항목을 1~${max}개 입력하세요.`);
  return [...new Set(value.map(item => text(item, label)))];
}

function scopePath(value) {
  const normalized = text(value, "수정 범위", 500).replace(/\\/g, "/").replace(/\/$/, "");
  if (normalized.startsWith("/") || normalized.split("/").some(part => !part || part === "." || part === ".." || /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    fail("수정 범위는 상위 폴더 이동·와일드카드 없는 상대 파일/폴더 경로여야 합니다.");
  }
  return normalized;
}

function positiveInteger(value, fallback, max, label) {
  const number = value === undefined ? fallback : value;
  if (!Number.isSafeInteger(number) || number < 1 || number > max) fail(`${label} 값을 확인하세요.`);
  return number;
}

export function normalizeGoalPlan(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("목표 입력이 필요합니다.");
  const roles = input.roles || executionPolicy.leadership.goalRoles;
  if (input.reviewMode !== undefined && !["basic", "staged-v1"].includes(input.reviewMode)) fail("검토 방식을 확인하세요.");
  if (!["planner", "implementer", "reviewer"].every(role => ["codex", "claude"].includes(roles[role]))) fail("역할별 구독 제공자를 선택하세요.");
  if (input.unity && (!Array.isArray(input.unity.modes) || !input.unity.modes.length || input.unity.modes.some(mode => !["EditMode", "PlayMode"].includes(mode)))) fail("Unity 검증 모드를 선택하세요.");
  const scope = lines(input.scope, "수정 범위").map(scopePath);
  const optionalList = (value, label) => value === undefined || Array.isArray(value) && !value.length ? [] : lines(value, label);
  const expectedFiles = optionalList(input.expectedFiles, "필수 산출물").map(scopePath);
  if (expectedFiles.some(file => !inGoalScope(file, scope))) fail("필수 산출물은 승인한 범위 안의 상대 파일 경로여야 합니다.");
  const expectedTests = optionalList(input.expectedTests, "필수 테스트");
  if (expectedTests.some(name => name.length > 500 || /[\r\n]/.test(name))) fail("필수 테스트는 한 줄에 하나씩 정확한 이름으로 지정하세요.");
  return {
    title: text(input.title, "목표 제목", 160),
    objective: text(input.objective, "목표", 20_000),
    acceptanceCriteria: lines(input.acceptanceCriteria, "완료 조건"),
    scope,
    ...(expectedFiles.length ? { expectedFiles } : {}),
    ...(expectedTests.length ? { expectedTests } : {}),
    testPlan: lines(input.testPlan, "검증 계획"),
    workdir: text(input.workdir, "프로젝트 작업 폴더", 2000),
    roles: { planner: roles.planner, implementer: roles.implementer, reviewer: roles.reviewer },
    ...(input.reviewMode !== undefined ? { reviewMode: input.reviewMode } : {}),
    limits: {
      maxAttempts: positiveInteger(input.limits?.maxAttempts, 10, 100, "최대 구현 시도"),
      maxMinutes: positiveInteger(input.limits?.maxMinutes, 30, 480, "최대 실행 시간"),
      repeatedErrorLimit: 3,
    },
    requiresVisualEvidence: input.requiresVisualEvidence === true,
    requiresHumanReview: input.requiresHumanReview === true,
    ...(input.unity ? { unity: { modes: [...new Set(input.unity.modes)] } } : {}),
    ...(input.handoff ? { handoff: normalizeHandoffReference(input.handoff) } : {}),
  };
}

export const goalPlanHash = plan => crypto.createHash("sha256").update(JSON.stringify(plan)).digest("hex");

function validateRecord(record, project, id) {
  if (!record || record.schemaVersion !== 1 || record.id !== id || record.project !== project
    || !Number.isSafeInteger(record.revision) || record.revision < 1
    || !["draft", "approved", "running", "paused", "interrupted", "needs_review", "completed", "canceled"].includes(record.status)
    || !["tasks", "attempts", "evidence", "artifacts", "events"].every(key => Array.isArray(record[key]))) {
    fail("목표 기록 형식이 손상되었거나 지원하지 않는 버전입니다. 원본을 보존했습니다.", "CORRUPT_GOAL");
  }
  if (goalPlanHash(normalizeGoalPlan(record.plan)) !== record.planHash) fail("목표 계획 무결성 확인에 실패했습니다.", "CORRUPT_GOAL");
  return record;
}

export function readGoalRecord(project, id) {
  const file = goalFile(project, id);
  if (!fs.existsSync(file)) fail("목표를 찾지 못했습니다.", "GOAL_NOT_FOUND");
  if (fs.statSync(file).size > 10 * 1024 * 1024) fail("목표 기록이 너무 큽니다.", "CORRUPT_GOAL");
  let record;
  try { record = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { fail("목표 기록을 읽지 못했습니다. 원본을 보존했습니다.", "CORRUPT_GOAL"); }
  return validateRecord(record, project, id);
}

export function listGoalRecords(project) {
  const dir = goalDirectory(project);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => /^goal-[a-z0-9-]+\.json$/.test(name))
    .map(name => readGoalRecord(project, name.slice(0, -5)))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

// 각 변경은 동기식 잠금 안에서 revision을 확인하고 임시 파일을 원자적으로 교체한다.
// 실행기 잠금과는 별개다. 이 잠금이 사라졌다고 실행 작업을 재개하지 않는다.
function withStoreLock(project, run) {
  const dir = goalDirectory(project, true);
  const lock = path.join(dir, ".store.lock");
  if (fs.existsSync(`${lock}.recovery`)) fail("목표 저장소 잠금 복구 중입니다.", "GOAL_STORE_BUSY");
  let fd;
  try { fd = fs.openSync(lock, "wx"); }
  catch (error) {
    if (error.code === "EEXIST") fail("목표 저장소가 잠겨 있습니다. 다른 저장 작업 또는 이전 종료 상태를 확인하세요.", "GOAL_STORE_BUSY");
    throw error;
  }
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
    if (fs.existsSync(`${lock}.recovery`)) fail("목표 저장소 잠금 복구 중입니다.", "GOAL_STORE_BUSY");
    return run();
  } finally { fs.closeSync(fd); fs.unlinkSync(lock); }
}

export function inspectGoalStoreLock(project) {
  const lock = path.join(goalDirectory(project), ".store.lock");
  if (!fs.existsSync(lock)) return null;
  if (!fs.lstatSync(lock).isFile()) fail("목표 저장소 잠금 경로가 올바르지 않습니다.");
  const raw = fs.readFileSync(lock, "utf8");
  let record;
  try { record = JSON.parse(raw); } catch { fail("잠금 소유자를 읽을 수 없어 원본을 보존했습니다."); }
  return { pid: record.pid, createdAt: record.createdAt, alive: processIsAlive(record.pid), hash: crypto.createHash("sha256").update(raw).digest("hex") };
}

export function recoverGoalStoreLock(project, expectedHash) {
  const lock = path.join(goalDirectory(project), ".store.lock");
  const guard = `${lock}.recovery`;
  const fd = fs.openSync(guard, "wx");
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid }));
    const owner = inspectGoalStoreLock(project);
    if (!owner || owner.alive || owner.hash !== expectedHash) fail("저장 프로세스 종료와 잠금 일치를 확인할 수 없습니다.");
    fs.unlinkSync(lock);
  } finally { fs.closeSync(fd); fs.unlinkSync(guard); }
}

function saveRecord(record) {
  validateRecord(record, record.project, record.id);
  const file = goalFile(record.project, record.id);
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, "wx");
    fs.writeFileSync(fd, JSON.stringify(record, null, 2), "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
  return record;
}

function event(record, type, detail) {
  record.events.push({ sequence: record.events.length + 1, type, at: Date.now(), detail });
}

export function createGoalRecord(project, input) {
  const plan = normalizeGoalPlan(input);
  return withStoreLock(project, () => {
    if (plan.handoff) {
      approvedHandoffItems(project, plan.handoff);
      const existing = listGoalRecords(project).find(goal => goal.plan.handoff && goalPlanHash(goal.plan.handoff) === goalPlanHash(plan.handoff)
        && path.resolve(goal.plan.workdir).toLowerCase() === path.resolve(plan.workdir).toLowerCase());
      if (existing) return existing;
    }
    const now = Date.now();
    const record = {
      schemaVersion: 1, id: `goal-${crypto.randomUUID()}`, project, revision: 1,
      createdAt: now, updatedAt: now, status: "draft", plan, planHash: goalPlanHash(plan),
      approval: null, tasks: [], attempts: [], evidence: [], artifacts: [], events: [],
    };
    event(record, "created", "목표 초안 저장 · 실행하지 않음");
    return saveRecord(record);
  });
}

function revise(project, id, expectedRevision, change) {
  return withStoreLock(project, () => {
    const record = readGoalRecord(project, id);
    if (record.revision !== expectedRevision) fail("다른 창에서 목표가 변경되었습니다. 새로고침 후 다시 시도하세요.", "GOAL_CONFLICT");
    change(record);
    record.revision += 1;
    record.updatedAt = Date.now();
    return saveRecord(record);
  });
}

// 서버 실행기 전용. HTTP 입력으로 콜백·완료 상태를 직접 받지 않는다.
export function updateGoalExecution(project, id, expectedRevision, change) {
  return revise(project, id, expectedRevision, record => {
    const approvedPlan = record.planHash;
    change(record);
    if (record.planHash !== approvedPlan || goalPlanHash(normalizeGoalPlan(record.plan)) !== approvedPlan) fail("실행 중 목표 계획을 변경할 수 없습니다.");
  });
}

export function goalAttemptDirectory(project, id, attemptId) {
  if (!safeId(id) || !safeId(attemptId) || !attemptId.startsWith("attempt-")) fail("잘못된 실행 시도 ID입니다.");
  readGoalRecord(project, id);
  const parent = path.join(goalDirectory(project), id);
  if (fs.existsSync(parent)) realDirectory(parent);
  const target = path.join(parent, attemptId);
  if (fs.existsSync(target)) realDirectory(target);
  return target;
}

export function updateGoalDraft(project, id, input, expectedRevision) {
  const plan = normalizeGoalPlan(input);
  return revise(project, id, expectedRevision, record => {
    if (plan.handoff) approvedHandoffItems(project, plan.handoff);
    if (!["draft", "approved"].includes(record.status) || record.attempts.length) fail("실행 이력이 있는 목표는 초안으로 덮어쓸 수 없습니다.");
    record.plan = plan;
    record.planHash = goalPlanHash(plan);
    record.approval = null;
    record.status = "draft";
    event(record, "draft_updated", "계획 변경 · 이전 승인 무효화");
  });
}

export function approveGoalPlan(project, id, expectedRevision, expectedPlanHash) {
  return revise(project, id, expectedRevision, record => {
    if (record.plan.handoff) approvedHandoffItems(project, record.plan.handoff);
    if (record.status !== "draft" || expectedPlanHash !== record.planHash) fail("현재 목표 초안을 확인한 뒤 승인하세요.", "GOAL_CONFLICT");
    if (!path.isAbsolute(record.plan.workdir)) fail("프로젝트 작업 폴더는 절대 경로여야 합니다.");
    realDirectory(record.plan.workdir);
    record.status = "approved";
    record.approval = { planHash: record.planHash, at: Date.now() };
    event(record, "plan_approved", "목표 계획 승인 · 실행 시작은 별도");
  });
}

/** 중단 후 사용자가 확인한 현재 파일 버전에 재승인한다. 실행은 별도다. */
export function reapproveGoalExecution(project, id, expectedRevision, expectedPlanHash, workspaceRevision, limits) {
  return revise(project, id, expectedRevision, record => {
    if (!["paused", "interrupted"].includes(record.status) || record.execution || record.planHash !== expectedPlanHash) fail("중단된 목표와 실행 상태를 먼저 확인하세요.");
    const snapshot = snapshotGoalWorkspace(record.plan);
    if (snapshot.revision !== workspaceRevision) fail("확인 이후 파일이 변경되었습니다. 다시 확인하세요.", "GOAL_CONFLICT");
    if (limits) {
      const next = normalizeGoalPlan({ ...record.plan, limits: { ...record.plan.limits, ...limits } });
      if (next.limits.maxAttempts < record.plan.limits.maxAttempts || next.limits.maxMinutes < record.plan.limits.maxMinutes) fail("재개 시 실행 한도는 현재 값 이상이어야 합니다.");
      record.plan = next;
      record.planHash = goalPlanHash(next);
    }
    record.approval = { planHash: record.planHash, at: Date.now(), workspaceRevision };
    record.checkpoint = { revision: snapshot.revision, at: snapshot.capturedAt };
    record.retryFromAttempt = record.attempts.length;
    delete record.supervisor;
    // 이전 완료 작업도 현재 버전에서 다시 검사한다. 과거 증거는 삭제하지 않는다.
    record.tasks = record.tasks.map(task => ({ ...task, status: "pending" }));
    record.status = "approved";
    record.stopReason = null;
    event(record, "execution_reapproved", "현재 파일 버전·실행 한도 확인 후 재승인 · 실행 대기");
  });
}

/** 백업 복원본은 새 프로젝트에 연결하고 이전 실행 승인을 상속하지 않는다. */
export function rebindRestoredGoal(input, sourceProject, targetProject) {
  if (!safeId(targetProject)) fail("복원할 프로젝트 ID가 올바르지 않습니다.");
  const record = structuredClone(validateRecord(input, sourceProject, input?.id));
  record.restoredFrom = { project: sourceProject, revision: record.revision, status: record.status, approval: record.approval, execution: record.execution || null };
  record.project = targetProject;
  delete record.supervisor;
  record.revision += 1;
  record.updatedAt = Date.now();
  record.approval = null;
  record.execution = null;
  record.status = record.attempts.length ? "interrupted" : "draft";
  event(record, "restored", "백업에서 복원 · 작업 폴더·실제 변경·증거 재확인 및 재승인 필요");
  return validateRecord(record, targetProject, record.id);
}
