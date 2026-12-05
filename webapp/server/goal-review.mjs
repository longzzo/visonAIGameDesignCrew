import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { loadImage } from "@napi-rs/canvas";
import { readGoalRecord, updateGoalExecution, goalAttemptDirectory } from "./goal-store.mjs";
import { snapshotGoalWorkspace } from "./goal-workspace.mjs";
import { verificationPassed, reviewPassed } from "./goal-runner.mjs";
import { acquireWorkspaceLease } from "./workspace-lease.mjs";
import { captureGoalUnity } from "./goal-unity.mjs";
import { auditGoalAttempt } from "./goal-supervisor.mjs";

const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const event = (goal, type, detail) => goal.events.push({ sequence: goal.events.length + 1, at: Date.now(), type, detail });

export function inspectGoalReview(goal, snapshot, audit) {
  if (goal.status !== "needs_review" || goal.execution || goal.approval?.planHash !== goal.planHash) throw new Error("실행 종료 후 사용자 확인을 기다리는 목표만 검토할 수 있습니다.");
  if (!goal.tasks.length || goal.tasks.some(task => task.status !== "completed")) throw new Error("완료되지 않은 작업이 있습니다.");
  const covered = new Set(goal.tasks.flatMap(task => task.criteria));
  if (goal.plan.acceptanceCriteria.some((_, index) => !covered.has(index))) throw new Error("검증 작업에서 완료 조건이 누락되었습니다.");
  snapshot ||= snapshotGoalWorkspace(goal.plan);
  const latest = goal.attempts.at(-1);
  const proof = goal.evidence.find(item => item.id === latest?.evidenceIds?.at(-1));
  if (latest) {
    audit ||= auditGoalAttempt(goal, latest, snapshot, { final: true });
    if (audit.status === "hold") throw new Error("감독 보류 · 호스트 테스트·산출물 확인 필요 · " + audit.findings[0].detail);
  }
  if (goal.checkpoint?.revision !== snapshot.revision || latest?.status !== "passed" || !reviewPassed(latest.review, { mode: goal.plan.reviewMode,
    revision: snapshot.revision, runId: proof?.runId, criteria: goal.plan.acceptanceCriteria.map((_, index) => index) })
    || proof?.accepted !== true || !goal.tasks.find(task => task.id === latest.taskId)?.evidenceIds.includes(proof.id)
    || !verificationPassed(proof, snapshot.revision, latest.appliedAt)) throw new Error("최신 파일과 일치하는 호스트 테스트·독립 리뷰가 없습니다. 수정 요청 후 재검증하세요.");
  return { workspaceRevision: snapshot.revision, proof, attempt: latest };
}

async function pngBytes(base64) {
  if (typeof base64 !== "string" || base64.length > 6 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error("PNG 화면 증거의 형식·크기를 확인하세요.");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length < 33 || bytes.toString("base64") !== base64 || bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" || bytes.toString("ascii", 12, 16) !== "IHDR") throw new Error("유효한 PNG 화면 증거가 아닙니다.");
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width > 4096 || height > 4096 || width * height > 8_000_000) throw new Error("화면 증거 해상도를 확인하세요.");
  const decoded = await loadImage(bytes);
  if (decoded.width !== width || decoded.height !== height) throw new Error("PNG 이미지 디코딩 확인에 실패했습니다.");
  return { bytes, width, height };
}

export async function captureGoalReview(project, id, expectedRevision, capture = captureGoalUnity) {
  const initial = readGoalRecord(project, id);
  if (initial.revision !== expectedRevision) throw new Error("목표가 변경되었습니다. 새로고침하세요.");
  const lease = acquireWorkspaceLease(initial.plan.workdir, { project, id, action: "visual-review" });
  try {
    const before = inspectGoalReview(initial);
    const startedAt = Date.now();
    const image = await capture(initial);
    if (image?.source !== "unity-coplay" || image.view !== "game_view" || image.mode !== "play" || !image.instanceId
      || !Number.isFinite(image.capturedAt) || image.capturedAt < startedAt || image.capturedAt > Date.now()) throw new Error("실행 화면의 출처·시점을 확인할 수 없습니다.");
    const png = await pngBytes(image.base64);
    const current = readGoalRecord(project, id);
    if (current.revision !== expectedRevision || inspectGoalReview(current).workspaceRevision !== before.workspaceRevision) throw new Error("화면 캡처 중 목표 또는 파일이 변경되었습니다. 다시 검증하세요.");
    const visualId = `visual-${crypto.randomUUID()}`, artifactId = `artifact-${crypto.randomUUID()}`;
    const filename = `${visualId}.json`;
    const directory = goalAttemptDirectory(project, id, before.attempt.id);
    fs.mkdirSync(directory, { recursive: true });
    const visual = { id: visualId, artifactId, workspaceRevision: before.workspaceRevision, capturedAt: image.capturedAt,
      sha256: sha(png.bytes), width: png.width, height: png.height, instanceId: image.instanceId, source: image.source, view: image.view, mode: image.mode };
    const target = path.join(directory, filename);
    const fd = fs.openSync(target, "wx", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ ...visual, base64: image.base64 })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    return updateGoalExecution(project, id, expectedRevision, goal => {
      if (inspectGoalReview(goal).workspaceRevision !== before.workspaceRevision) throw new Error("파일이 변경되었습니다. 다시 검증하세요.");
      (goal.visualEvidence ||= []).push(visual);
      goal.artifacts.push({ id: artifactId, taskId: before.attempt.taskId, attemptId: before.attempt.id, kind: "unity_capture",
        relativePath: `${id}/${before.attempt.id}/${filename}`, createdAt: Date.now() });
      event(goal, "visual_captured", "Unity 실행 화면 저장 · 사용자 확인 대기");
    });
  } finally { lease.release(); }
}

export function readGoalVisual(goal, visualId, expectedAttempt) {
  const visual = goal.visualEvidence?.find(item => item.id === visualId);
  const artifact = goal.artifacts.find(item => item.id === visual?.artifactId && item.kind === "unity_capture");
  if (!visual || !artifact || !/^visual-[a-z0-9-]+$/.test(visual.id)
    || artifact.relativePath !== `${goal.id}/${artifact.attemptId}/${visual.id}.json`) throw new Error("화면 증거를 찾지 못했습니다.");
  if (expectedAttempt && (artifact.attemptId !== expectedAttempt.id || artifact.taskId !== expectedAttempt.taskId))
    throw new Error("이번 작업·시도에서 캡처한 화면을 선택하세요.");
  const file = path.join(goalAttemptDirectory(goal.project, goal.id, artifact.attemptId), `${visual.id}.json`);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 7 * 1024 * 1024) throw new Error("화면 증거 파일이 올바르지 않습니다.");
  const content = JSON.parse(fs.readFileSync(file, "utf8"));
  if (typeof content?.base64 !== "string" || Object.entries(visual).some(([key, value]) => content[key] !== value)
    || sha(Buffer.from(content.base64, "base64")) !== visual.sha256) throw new Error("화면 증거가 변경되거나 손상되었습니다.");
  return { ...visual, base64: content.base64 };
}

export function reviewGoalResult(project, id, expectedRevision, input) {
  const initial = readGoalRecord(project, id);
  const lease = acquireWorkspaceLease(initial.plan.workdir, { project, id, action: "user-review" });
  try {
    let hold;
    const updated = updateGoalExecution(project, id, expectedRevision, goal => {
      if (goal.status !== "needs_review" || goal.execution) throw new Error("사용자 확인 대기 상태가 아닙니다.");
      if (!["accept", "request_changes"].includes(input?.decision) || typeof input.notes !== "string" || !input.notes.trim() || input.notes.length > 4000) throw new Error("확인 결과와 구체적인 검토 메모를 입력하세요.");
      const snapshot = snapshotGoalWorkspace(goal.plan);
      if (snapshot.revision !== input.workspaceRevision) throw new Error("미리보기 이후 파일이 변경되었습니다. 현재 파일을 다시 확인하세요.");
      let visual = null;
      if (input.decision === "accept") {
        const latest = goal.attempts.at(-1);
        const audit = latest && auditGoalAttempt(goal, latest, snapshot, { final: true });
        if (audit) {
          goal.supervisor = latest.supervisor = audit;
          if (audit.status === "hold") {
            hold = "감독 보류 · 호스트 테스트·산출물 확인 필요 · " + audit.findings[0].detail;
            goal.status = "paused";
            goal.stopReason = hold;
            const task = goal.tasks.find(item => item.id === latest.taskId);
            if (task) task.status = "pending";
            event(goal, "supervisor_hold", hold);
            return;
          }
        }
        const review = inspectGoalReview(goal, snapshot, audit);
        if (input.confirmed !== true || goal.plan.requiresHumanReview && input.played !== true) throw new Error("완료 조건과 필요한 실제 조작 확인에 동의하세요.");
        if (goal.plan.requiresVisualEvidence) {
          visual = readGoalVisual(goal, input.visualEvidenceId, review.attempt);
          if (visual.workspaceRevision !== review.workspaceRevision || visual.capturedAt < review.proof.finishedAt || input.visualConfirmed !== true) throw new Error("최신 테스트 이후 실행 화면을 열어 확인하세요.");
        }
        goal.status = "completed"; goal.stopReason = null;
      } else {
        delete goal.supervisor;
        goal.status = "paused"; goal.stopReason = `사용자 수정 요청: ${input.notes.trim()}`;
        goal.approval = null;
        goal.tasks = goal.tasks.map(task => ({ ...task, status: "pending" }));
      }
      const review = { at: Date.now(), decision: input.decision, notes: input.notes.trim(), workspaceRevision: snapshot.revision,
        visualEvidenceId: visual?.id || null, confirmed: input.confirmed === true, played: input.played === true, source: "user" };
      (goal.userReviews ||= []).push(review);
      event(goal, input.decision === "accept" ? "user_accepted" : "user_changes_requested", review.notes);
    });
    if (hold) throw new Error(hold);
    return updated;
  } finally { lease.release(); }
}
