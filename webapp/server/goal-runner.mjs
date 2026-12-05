import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readGoalRecord, updateGoalExecution, goalAttemptDirectory } from "./goal-store.mjs";
import { applyGoalChanges, inGoalScope, snapshotGoalWorkspace, digest, inspectGoalJournal } from "./goal-workspace.mjs";
import { acquireWorkspaceLease, processIsAlive, inspectWorkspaceLease, recoverWorkspaceLease } from "./workspace-lease.mjs";
import { stagedReviewPassed, reviewCriteria } from "./goal-review-contract.mjs";
import { goalStopInfo } from "./goal-failure.mjs";
import { auditGoalAttempt, testClaims, verificationPassed } from "./goal-supervisor.mjs";

export { verificationPassed };

const terminal = new Set(["completed", "canceled"]);
const message = error => String(error?.message || error).slice(0, 2000);
const event = (record, type, detail) => record.events.push({ sequence: record.events.length + 1, at: Date.now(), type, detail });
const errorKey = text => digest(String(text).replace(/\b\d+(?:\.\d+)?\b/g, "#").replace(/\s+/g, " ").trim());

function registerChangeJournal(goal, attempt, bytes) {
  const id = `artifact-${crypto.randomUUID()}`;
  goal.artifacts.push({ id, taskId: attempt.taskId, attemptId: attempt.id, kind: "change_journal",
    relativePath: `${goal.id}/${attempt.id}/changes.json`, createdAt: Date.now(), sha256: digest(bytes) });
  attempt.artifactIds.push(id);
}

function normalizeTasks(input, plan) {
  if (!Array.isArray(input) || !input.length || input.length > 20) throw new Error("작업 분할은 1~20개 항목이어야 합니다.");
  const covered = new Set();
  const tasks = input.map((task, index) => {
    if (typeof task?.title !== "string" || !task.title.trim() || task.title.length > 2000
      || !Array.isArray(task.criteria) || !task.criteria.length || !task.criteria.every(value => Number.isInteger(value) && value >= 0 && value < plan.acceptanceCriteria.length)
      || !Array.isArray(task.scope) || !task.scope.length || !task.scope.every(value => inGoalScope(value, plan.scope))) throw new Error("작업 분할의 완료 조건 또는 수정 범위를 확인하세요.");
    task.criteria.forEach(value => covered.add(value));
    return { id: `task-${index + 1}`, title: task.title.trim(), criteria: [...new Set(task.criteria)], scope: [...new Set(task.scope)], status: "pending", evidenceIds: [] };
  });
  if (covered.size !== plan.acceptanceCriteria.length) throw new Error("작업 분할에서 완료 조건 일부가 누락되었습니다.");
  return tasks;
}

/** 형식상 승인만 있고 검토 설명이 없는 응답은 통과시키지 않는다. 내용의 사실성은 별도 증거로 확인한다. */
export function reviewPassed(review, context) {
  if (context?.mode === "staged-v1" || review?.protocol === "staged-v1") return stagedReviewPassed(review, context);
  return !!review && !Array.isArray(review) && review.verdict === "accepted"
    && typeof review.summary === "string" && !!review.summary.trim() && review.summary.length <= 8000;
}

/** 어댑터는 시작 전에 준비 상태를 검사한다. 시작/재개는 명시적 호출만 허용한다. */
export function createGoalRunner(adapters) {
  for (const name of ["preflight", "plan", "implement", "verify", "review"]) if (typeof adapters[name] !== "function") throw new Error(`실행 어댑터 누락: ${name}`);
  const active = new Map();
  const key = (project, id) => `${project}:${id}`;
  const read = (project, id) => readGoalRecord(project, id);
  const change = (project, id, fn) => {
    const record = read(project, id);
    return updateGoalExecution(project, id, record.revision, fn);
  };

  async function start(project, id, expectedRevision, options = {}) {
    let record = read(project, id);
    if (active.has(key(project, id)) || record.status === "running") throw new Error("목표가 이미 실행 중이거나 이전 실행 확인이 필요합니다.");
    if (record.revision !== expectedRevision) throw new Error("목표가 변경되었습니다. 새로고침하세요.");
    if (record.stopInfo?.outcome === "unknown" && options.acknowledgeUnknownOutcome !== true) throw new Error("이전 구독 호출의 결과가 불명입니다. 저장된 결과·사용량을 확인하고 재요청에 동의하세요.");
    if (!["approved", "paused", "interrupted"].includes(record.status) || record.approval?.planHash !== record.planHash) throw new Error("현재 계획의 승인이 필요합니다.");
    if (record.attempts.length >= record.plan.limits.maxAttempts || (record.elapsedMs || 0) >= record.plan.limits.maxMinutes * 60_000) throw new Error("목표 실행 한도에 도달했습니다. 한도 연장이 필요합니다.");
    // 재개 전에 실제 파일과 실행기 준비 상태를 다시 확인한다. 자동 실행하지 않는다.
    const lease = acquireWorkspaceLease(record.plan.workdir, { project, id });
    const state = { controller: new AbortController(), requested: null, completion: null, lease, startedAt: null };
    active.set(key(project, id), state);
    try {
      const snapshot = snapshotGoalWorkspace(record.plan);
      if (record.checkpoint?.revision && record.checkpoint.revision !== snapshot.revision) throw new Error("중단 이후 파일이 변경되었습니다. 변경 내용을 확인하고 재승인해야 합니다.");
      const runtime = await adapters.preflight({ goal: record, signal: state.controller.signal });
      state.controller.signal.throwIfAborted();
      // 비동기 준비 중 사용자가 초안을 바꿨으면 이전 계획을 시작하지 않는다.
      record = read(project, id);
      if (record.revision !== expectedRevision) throw new Error("준비 중 목표가 변경되었습니다. 다시 확인하세요.");
      state.startedAt = Date.now();
      record = change(project, id, current => {
        current.status = "running";
        delete current.supervisor;
        current.stopReason = null;
        if (current.stopInfo?.outcome === "unknown") event(current, "unknown_outcome_acknowledged", "사용자가 이전 결과 불명·추가 사용량 가능성을 확인하고 새 시도에 동의");
        current.stopInfo = null;
        current.checkpoint = { revision: snapshot.revision, at: snapshot.capturedAt };
        current.execution = { pid: process.pid, token: lease.token, startedAt: state.startedAt, roles: { ...current.plan.roles }, runtime: runtime || null };
        event(current, "started", current.attempts.length ? "파일·실행 준비 확인 후 명시적 재개" : "승인한 목표 실행 시작");
      });
      const remaining = record.plan.limits.maxMinutes * 60_000 - (record.elapsedMs || 0);
      const timer = setTimeout(() => { state.requested = "time_limit"; state.controller.abort(new Error("목표 실행 시간 한도에 도달했습니다.")); }, remaining);
      state.completion = execute(project, id, state).finally(() => {
        clearTimeout(timer);
        // 어댑터가 실제로 종료된 뒤에만 쓰기 잠금을 해제한다.
        try { lease.release(); } finally { active.delete(key(project, id)); }
      });
      // 요청 응답 이후에도 처리되지 않은 Promise 오류를 만들지 않는다. 상태 기록은 execute에서 한다.
      state.completion.catch(() => {});
      return record;
    } catch (error) {
      active.delete(key(project, id));
      lease.release();
      throw error;
    }
  }

  async function execute(project, id, state) {
    const signal = state.controller.signal;
    let currentAttemptId = null;
    let currentStage = "plan";
    try {
      let record = read(project, id);
      if (!record.tasks.length) {
        const tasks = normalizeTasks(await adapters.plan({ goal: record, signal }), record.plan);
        signal.throwIfAborted();
        change(project, id, current => { current.tasks = tasks; event(current, "planned", `${tasks.length}개 작업으로 분할`); });
      }
      while (true) {
        signal.throwIfAborted();
        record = read(project, id);
        const task = record.tasks.find(item => item.status !== "completed");
        if (!task) {
          const snapshot = snapshotGoalWorkspace(record.plan);
          const revision = snapshot.revision;
          const latest = record.attempts.at(-1);
          const proof = record.evidence.find(item => item.id === latest?.evidenceIds?.at(-1));
          if (!latest) throw new Error("현재 목표를 검증한 시도가 없습니다.");
          const audit = auditGoalAttempt(record, latest, snapshot, { final: true });
          if (audit.status === "hold") {
            change(project, id, current => {
              current.supervisor = audit;
              current.attempts.at(-1).supervisor = audit;
              current.tasks.find(item => item.id === latest.taskId).status = "pending";
              event(current, "supervisor_hold", audit.findings[0].detail);
            });
            throw new Error("감독 보류 · " + audit.findings[0].detail);
          }
          if (latest.status !== "passed" || !record.tasks.find(item => item.id === latest.taskId)?.evidenceIds.includes(proof?.id)
            || !reviewPassed(latest.review, { mode: record.plan.reviewMode, revision, runId: proof?.runId,
            criteria: record.plan.acceptanceCriteria.map((_, index) => index) }) || !verificationPassed(proof, revision, latest.appliedAt)) throw new Error("현재 파일 버전에 대한 전체 목표 검증 증거가 없습니다.");
          change(project, id, current => {
            current.supervisor = audit;
            current.attempts.at(-1).supervisor = audit;
            // 시각 증거·사용자 확인은 별도 단계이며 여기서 자동 승인하지 않는다.
            current.status = current.plan.requiresVisualEvidence || current.plan.requiresHumanReview ? "needs_review" : "completed";
            current.stopReason = current.status === "needs_review" ? "실행 화면 증거·사용자 확인 필요" : null;
            event(current, current.status, "모든 작업의 호스트 테스트·AI 리뷰 완료");
          });
          break;
        }
        if (record.attempts.length >= record.plan.limits.maxAttempts) throw new Error("최대 구현 시도 한도에 도달했습니다.");
        const previous = record.attempts.slice(record.retryFromAttempt || 0).filter(item => item.taskId === task.id).slice(-3);
        if (previous.length === 3 && previous.every(item => item.errorKey && item.errorKey === previous[0].errorKey)) throw new Error("동일 오류가 3회 반복되어 중지했습니다.");
        const before = snapshotGoalWorkspace(record.plan);
        if (before.revision !== record.checkpoint.revision) throw new Error("다른 작업에서 파일을 변경했습니다. 다시 확인해야 합니다.");
        const attemptId = `attempt-${crypto.randomUUID()}`;
        currentAttemptId = attemptId;
        change(project, id, current => {
          current.tasks.find(item => item.id === task.id).status = "running";
          current.attempts.push({ id: attemptId, taskId: task.id, provider: current.plan.roles.implementer, startedAt: Date.now(), status: "implementing", beforeRevision: before.revision, evidenceIds: [], artifactIds: [] });
          event(current, "attempt_started", `${task.id} · ${current.plan.roles.implementer} 구현 시도`);
        });
        currentStage = "implement";
        const proposal = await adapters.implement({ goal: read(project, id), task, snapshot: before, signal });
        signal.throwIfAborted();
        if (!Array.isArray(proposal?.changes) || proposal.changes.some(item => !inGoalScope(item.path, task.scope))) throw new Error("작업 범위를 벗어난 구현 응답입니다.");
        const claimedTests = testClaims(proposal.claimedTests);
        const journalDirectory = goalAttemptDirectory(project, id, attemptId);
        let applied;
        try {
          applied = applyGoalChanges(record.plan, proposal.changes, before.revision, journalDirectory, signal);
        } catch (error) {
          const file = path.join(journalDirectory, "changes.json");
          if (fs.existsSync(file)) {
            const bytes = fs.readFileSync(file);
            const journal = JSON.parse(bytes.toString("utf8"));
            if (journal.status === "interrupted") change(project, id, current => {
              const attempt = current.attempts.find(item => item.id === attemptId);
              registerChangeJournal(current, attempt, bytes);
              attempt.changedFiles = journal.changes.filter(item => item.applied === true);
            });
          }
          throw error;
        }
        change(project, id, current => {
          const attempt = current.attempts.find(item => item.id === attemptId);
          attempt.status = "verifying";
          attempt.afterRevision = applied.after.revision;
          attempt.appliedAt = applied.after.capturedAt;
          attempt.changedFiles = applied.changes;
          if (claimedTests.length) attempt.claimedTests = claimedTests;
          registerChangeJournal(current, attempt, fs.readFileSync(applied.journal));
          current.checkpoint = { revision: applied.after.revision, at: Date.now() };
          const unchanged = proposal.changes.length - applied.changes.length;
          const details = unchanged ? ` · 내용 동일 ${unchanged}개` : "";
          event(current, "changes_applied", `실제 변경 ${applied.changes.length}개${details} · 테스트 대기`);
        });
        currentStage = "verify";
        const result = await adapters.verify({ goal: read(project, id), task, attemptId, snapshot: applied.after, signal });
        signal.throwIfAborted();
        const afterTest = snapshotGoalWorkspace(record.plan);
        const passed = verificationPassed(result, applied.after.revision, applied.after.capturedAt) && afterTest.revision === applied.after.revision
          && !read(project, id).evidence.some(item => item.runId === result?.runId);
        const evidenceId = `evidence-${crypto.randomUUID()}`;
        const verifiedGoal = change(project, id, current => {
          current.evidence.push({ ...result, id: evidenceId, taskId: task.id, attemptId, accepted: passed });
          current.attempts.find(item => item.id === attemptId).evidenceIds.push(evidenceId);
          event(current, "verified", passed ? "호스트 검증 통과 · AI 리뷰 대기" : "검증 실패 또는 유효한 테스트 증거 없음");
        });
        let review = null;
        const lastTask = verifiedGoal.tasks.every(item => item.id === task.id || item.status === "completed");
        const attempt = verifiedGoal.attempts.find(item => item.id === attemptId);
        const hostAudit = auditGoalAttempt(verifiedGoal, attempt, afterTest, { final: lastTask });
        const shouldReview = passed && hostAudit.status === "passed";
        if (shouldReview) currentStage = "review";
        if (shouldReview) review = await adapters.review({ goal: verifiedGoal, task, evidence: result, signal,
          onReviewProgress(partial) {
            signal.throwIfAborted();
            change(project, id, current => {
              current.attempts.find(item => item.id === attemptId).review = partial;
              event(current, "review_stage", partial.quality?.status === "not_run" ? "요구사항 검토 기록 저장" : "코드 품질 검토 기록 저장");
            });
          } });
        signal.throwIfAborted();
        const audit = shouldReview ? auditGoalAttempt(read(project, id), attempt, snapshotGoalWorkspace(record.plan), { final: lastTask, review }) : hostAudit;
        const reviewed = shouldReview && reviewPassed(review, { mode: record.plan.reviewMode, revision: applied.after.revision,
          runId: result?.runId, criteria: reviewCriteria(verifiedGoal, task) });
        const done = reviewed && audit.status === "passed";
        const changedDuringTest = afterTest.revision !== applied.after.revision;
        const held = (passed || changedDuringTest) && audit.status === "hold";
        const changedFile = changedDuringTest && audit.findings.find(item =>
          ["file_hash_changed", "file_appeared", "file_disappeared"].includes(item.code));
        const failure = changedDuringTest ? "검증 중 파일이 변경되어 현재 버전의 테스트가 필요합니다." + (changedFile ? " " + changedFile.subject : "")
          : held ? "감독 보류 · " + audit.findings[0].detail
          : passed ? message(review?.summary || "AI 리뷰가 통과하지 않았습니다.") : message(result?.summary || "테스트 증거 누락·실패 또는 파일 버전 불일치");
        change(project, id, current => {
          const attempt = current.attempts.find(item => item.id === attemptId);
          attempt.status = done ? "passed" : "failed";
          attempt.finishedAt = Date.now();
          attempt.review = review;
          attempt.supervisor = audit;
          current.supervisor = audit;
          attempt.error = done ? null : failure;
          attempt.errorKey = done ? null : errorKey(failure);
          const target = current.tasks.find(item => item.id === task.id);
          target.status = done ? "completed" : "pending";
          target.evidenceIds.push(evidenceId);
          if (audit.status === "hold") event(current, "supervisor_hold", audit.findings[0].detail);
          event(current, done ? "task_completed" : "retry_needed", done ? task.title : failure);
        });
        currentAttemptId = null;
        if (held) throw new Error(failure);
      }
    } catch (error) {
      change(project, id, current => {
        current.status = state.requested === "cancel" ? "canceled" : "paused";
        current.stopReason = state.requested === "pause" ? "사용자가 일시정지했습니다." : state.requested === "cancel" ? "사용자가 취소했습니다. 이미 적용한 변경은 보존됩니다." : message(error);
        current.stopInfo = goalStopInfo(error, { stage: currentStage, requested: state.requested });
        if (current.stopInfo) (current.interruptions ||= []).push(current.stopInfo);
        if (currentAttemptId) {
          const attempt = current.attempts.find(item => item.id === currentAttemptId);
          attempt.status = "interrupted";
          attempt.finishedAt = Date.now();
          attempt.error = current.stopReason;
          if (current.stopInfo) attempt.stopInfo = current.stopInfo;
          if (attempt.afterRevision) {
            try {
              const final = current.tasks.every(item => item.id === attempt.taskId || item.status === "completed");
              current.supervisor = attempt.supervisor = auditGoalAttempt(current, attempt, snapshotGoalWorkspace(current.plan), { final });
            } catch {
              current.supervisor = attempt.supervisor = { status: "hold", checkedAt: Date.now(), workspaceRevision: attempt.afterRevision,
                taskId: attempt.taskId, attemptId: attempt.id, evidenceId: null, findings: [{ state: "unverified", code: "inspection_incomplete",
                  subject: attempt.id, detail: "중단 후 작업 파일과 호스트 증거 대조를 끝내지 못했습니다. 마지막 적용 버전을 표시합니다." }] };
            }
          }
          const task = current.tasks.find(item => item.id === attempt.taskId);
          task.status = "pending";
        }
        event(current, current.status, current.stopReason);
      });
    } finally {
      change(project, id, current => {
        current.elapsedMs = (current.elapsedMs || 0) + Date.now() - state.startedAt;
        current.execution = null;
      });
    }
    return read(project, id);
  }

  function stop(project, id, action = "pause") {
    if (!["pause", "cancel"].includes(action)) throw new Error("올바른 중지 동작이 필요합니다.");
    const state = active.get(key(project, id));
    if (state) {
      state.requested = action;
      state.controller.abort(new Error(action === "pause" ? "사용자 일시정지" : "사용자 취소"));
      return read(project, id); // 어댑터 종료 전에는 running 상태와 잠금을 유지한다.
    }
    const record = read(project, id);
    if (record.status === "running" || record.execution && processIsAlive(record.execution.pid)) throw new Error("이전 실행의 실제 프로세스 상태를 먼저 확인하세요.");
    if (terminal.has(record.status)) return record;
    return change(project, id, current => { current.status = action === "cancel" ? "canceled" : "paused"; current.stopReason = "사용자 요청"; event(current, current.status, current.stopReason); });
  }

  async function recover(project, id, expectedRevision) {
    const record = read(project, id);
    if (active.has(key(project, id)) || record.revision !== expectedRevision || terminal.has(record.status)) throw new Error("활성 실행 또는 변경된 목표는 복구할 수 없습니다.");
    if (record.execution && processIsAlive(record.execution.pid)) throw new Error("이전 실행 프로세스가 살아 있습니다. 종료를 확인해야 합니다.");
    const lease = inspectWorkspaceLease(record.plan.workdir);
    if (lease && (lease.alive || lease.token !== record.execution?.token)) throw new Error("다른 실행의 잠금이 있어 복구하지 않았습니다.");
    if (typeof adapters.reconcile !== "function") throw new Error("외부 테스트·도구 작업 상태를 확인할 복구 어댑터가 필요합니다.");
    // Unity 테스트 같은 외부 비동기 작업이 남았다면 재시작하지 않는다.
    const external = await adapters.reconcile({ goal: record });
    if (external?.idle !== true) throw new Error("외부 테스트·도구 작업의 종료를 아직 확인하지 못했습니다.");
    if (read(project, id).revision !== expectedRevision) throw new Error("복구 확인 중 목표가 변경되었습니다.");
    const journals = [];
    for (const attempt of record.attempts) {
      const file = path.join(goalAttemptDirectory(project, id, attempt.id), "changes.json");
      if (fs.existsSync(file)) {
        const inspection = inspectGoalJournal(file);
        journals.push({ attemptId: attempt.id, status: inspection.status, changes: inspection.changes.map(({ path, state }) => ({ path, state })) });
      }
    }
    const snapshot = snapshotGoalWorkspace(record.plan);
    if (lease) recoverWorkspaceLease(record.plan.workdir, lease.token);
    return change(project, id, current => {
      if (current.execution?.startedAt) {
        current.elapsedMs = Math.min(current.plan.limits.maxMinutes * 60_000, (current.elapsedMs || 0) + Math.max(0, Date.now() - current.execution.startedAt));
      }
      current.status = "interrupted";
      current.execution = null;
      current.approval = null;
      current.recovery = { at: Date.now(), workspaceRevision: snapshot.revision, journals, previousCheckpoint: current.checkpoint };
      for (const attempt of current.attempts) if (["implementing", "verifying"].includes(attempt.status)) { attempt.status = "interrupted"; attempt.finishedAt = Date.now(); }
      for (const task of current.tasks) if (task.status === "running") task.status = "pending";
      current.stopReason = "이전 프로세스·외부 작업 종료 확인. 파일 변경 기록을 확인하고 재승인하세요.";
      event(current, "recovered", current.stopReason);
    });
  }

  return { start, stop, recover, isActive: (project, id) => active.has(key(project, id)), wait: (project, id) => active.get(key(project, id))?.completion || Promise.resolve(read(project, id)) };
}
