import { directStudioRequest } from "./request-security.mjs";
import fs from "node:fs";
import path from "node:path";
import { approveGoalPlan, createGoalRecord, listGoalRecords, readGoalRecord, updateGoalDraft, reapproveGoalExecution, goalAttemptDirectory, inspectGoalStoreLock, recoverGoalStoreLock } from "./goal-store.mjs";
import { auditGoalAttempt } from "./goal-supervisor.mjs";
import { digest, snapshotGoalWorkspace } from "./goal-workspace.mjs";
import { goalRunner } from "./goal-service.mjs";
import { goalUnityPreflight } from "./goal-unity.mjs";
import { compareGoalHandoff } from "./handoff-code.mjs";
import { previewGoalContext, exportGoalContext, exportSupervisorRecheck, supervisorRecheckNote, latestSupervisorNote } from "./goal-context.mjs";
import { captureGoalReview, readGoalVisual, reviewGoalResult } from "./goal-review.mjs";
import { resolveCodexWorkdir } from "./readiness.mjs";
import { buildGoalReport, summarizeGoal } from "./goal-report.mjs";

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;
    let exceeded = false;
    req.setEncoding("utf8");
    req.on("data", chunk => {
      size += Buffer.byteLength(chunk);
      if (size > 256 * 1024) {
        body = "";
        exceeded = true;
        reject(Object.assign(new Error("목표 요청은 256 KiB 이하여야 합니다."), { code: "BODY_TOO_LARGE" }));
      } else if (!exceeded) body += chunk;
    });
    req.on("end", () => {
      if (exceeded) return;
      try { resolve(JSON.parse(body)); } catch { reject(new Error("올바른 JSON 요청이 필요합니다.")); }
    });
    req.on("error", reject);
    req.on("aborted", () => reject(new Error("요청이 중단되었습니다.")));
  });
}

export function goalApiPlugin({ resolveVault = () => null } = {}) {
  return {
    name: "vision-engine-goals",
    configureServer(server) {
      server.middlewares.use("/api/goals", (req, res) => {
        void (async () => {
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          const reply = (status, body) => { res.statusCode = status; res.end(JSON.stringify(body)); };
          try {
            if (!directStudioRequest(req)) return reply(403, { ok: false, error: "목표 원문·보고서 열람과 승인은 이 PC의 앱에서 진행하세요." });
            const url = new URL(req.url || "/", "http://local");
            if (url.pathname !== "/") return reply(404, { ok: false, error: "목표 API 경로를 확인하세요." });
            const project = url.searchParams.get("project") || "";
            if (req.method === "GET") {
              const id = url.searchParams.get("id");
              if (id && url.searchParams.get("supervisorNote") === "latest") {
                const note = latestSupervisorNote(readGoalRecord(project, id), resolveVault());
                return reply(200, { ok: true, note });
              }
              if (id && url.searchParams.get("report") === "1") return reply(200, { ok: true, report: buildGoalReport(readGoalRecord(project, id)) });
              if (!id && url.searchParams.get("summary") === "1") return reply(200, { ok: true, goals: listGoalRecords(project).map(summarizeGoal) });
              if (url.searchParams.get("diagnostics") === "1") return reply(200, { ok: true, storeLock: inspectGoalStoreLock(project), workdir: resolveCodexWorkdir().dir });
              if (id && url.searchParams.has("snapshot")) return reply(200, { ok: true, snapshot: snapshotGoalWorkspace(readGoalRecord(project, id).plan) });
              if (id && url.searchParams.has("artifact")) {
                const goal = readGoalRecord(project, id);
                const artifact = goal.artifacts.find(item => item.id === url.searchParams.get("artifact"));
                if (artifact?.kind === "unity_capture") throw new Error("실행 화면은 이 PC의 사용자 확인 화면에서 열어 주세요.");
                if (!artifact || !/^[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9.-]+\.json$/.test(artifact.relativePath)) throw new Error("산출물을 찾지 못했습니다.");
                const parts = artifact.relativePath.split("/");
                if (parts[0] !== id || parts[1] !== artifact.attemptId) throw new Error("산출물 경로가 목표와 다릅니다.");
                const file = path.join(goalAttemptDirectory(project, id, artifact.attemptId), parts[2]);
                const stat = fs.lstatSync(file);
                if (!stat.isFile() || stat.nlink !== 1 || stat.size > 10 * 1024 * 1024) throw new Error("산출물 파일이 올바르지 않습니다.");
                const bytes = fs.readFileSync(file);
                const currentSha256 = digest(bytes);
                if (artifact.sha256 != null && currentSha256 !== artifact.sha256) {
                  return reply(409, { ok: false, integrity: "mismatch", recordedSha256: artifact.sha256, currentSha256,
                    error: "저장 당시의 SHA-256과 현재 파일이 다릅니다. 실행 근거를 다시 대조하세요." });
                }
                return reply(200, { ok: true, artifact, currentSha256, integrity: artifact.sha256 ? "verified" : "unverified", content: bytes.toString("utf8") });
              }
              return reply(200, id ? { ok: true, goal: readGoalRecord(project, id) } : { ok: true, goals: listGoalRecords(project) });
            }
            if (req.method !== "POST") return reply(405, { ok: false, error: "GET 또는 POST만 허용합니다." });
            const input = await readJson(req);
            let goal;
            switch (input?.action) {
              case "recheck-supervisor": {
                const record = readGoalRecord(project, input.id);
                const attempt = record.attempts.at(-1);
                if (record.revision !== input.expectedRevision || !record.approval || record.approval.planHash !== record.planHash ||
                    !attempt || record.supervisor?.attemptId !== attempt.id) {
                  return reply(409, { ok: false, error: "최신 목표와 승인된 시도의 감독 기록을 다시 확인하세요." });
                }
                const final = record.tasks.every(task => task.id === attempt.taskId || task.status === "completed");
                const audit = auditGoalAttempt(record, attempt, snapshotGoalWorkspace(record.plan), { final });
                if (input.saveToVault === true) {
                  const note = supervisorRecheckNote(record, attempt, audit);
                  try {
                    const { notePath } = exportSupervisorRecheck(record, note, resolveVault());
                    return reply(200, { ok: true, audit, notePath });
                  } catch (error) {
                    return reply(200, { ok: true, audit, noteError: error.message, downloadableNote: note });
                  }
                }
                return reply(200, { ok: true, audit });
              }
              case "capture-visual": goal = await captureGoalReview(project, input.id, input.expectedRevision); break;
              case "read-visual": return reply(200, { ok: true, visual: readGoalVisual(readGoalRecord(project, input.id), input.visualEvidenceId) });
              case "review-result": goal = reviewGoalResult(project, input.id, input.expectedRevision, input); break;
              case "context-preview": return reply(200, { ok: true, context: previewGoalContext(readGoalRecord(project, input.id), resolveVault()) });
              case "context-export": {
                const exported = exportGoalContext(readGoalRecord(project, input.id), resolveVault(), input);
                return reply(200, { ok: true, message: `${exported.duplicate ? "이미 저장된 노트" : "새 노트 저장 완료"}: ${exported.notePath}` });
              }
              case "compare-handoff": return reply(200, { ok: true, comparison: compareGoalHandoff(readGoalRecord(project, input.id), input.checks || []) });
              case "check-unity":
                await goalUnityPreflight(readGoalRecord(project, input.id));
                return reply(200, { ok: true, message: "목표 폴더와 연결된 Unity Editor가 일치하고 검사 가능한 상태입니다. AI 호출·파일 수정·테스트 실행은 하지 않았습니다." });
              case "create": goal = createGoalRecord(project, input.plan); break;
              case "update": goal = updateGoalDraft(project, input.id, input.plan, input.expectedRevision); break;
              case "approve": goal = approveGoalPlan(project, input.id, input.expectedRevision, input.planHash); break;
              case "start":
                if (input.allowSubscription !== true) throw new Error("구독 사용 및 승인 범위 코드 전송 동의가 필요합니다.");
                goal = await goalRunner.start(project, input.id, input.expectedRevision, { acknowledgeUnknownOutcome: input.acknowledgeUnknownOutcome === true }); break;
              case "pause": goal = goalRunner.stop(project, input.id, "pause"); break;
              case "cancel": goal = goalRunner.stop(project, input.id, "cancel"); break;
              case "recover": goal = await goalRunner.recover(project, input.id, input.expectedRevision); break;
              case "reapprove": goal = reapproveGoalExecution(project, input.id, input.expectedRevision, input.planHash, input.workspaceRevision, input.limits); break;
              case "recover-store": recoverGoalStoreLock(project, input.lockHash); return reply(200, { ok: true });
              default: return reply(400, { ok: false, error: "지원하지 않는 목표 작업입니다. 저장·승인만으로 AI를 실행하지 않습니다." });
            }
            reply(200, { ok: true, goal });
          } catch (error) {
            const status = error.code === "GOAL_CONFLICT" || error.code === "GOAL_STORE_BUSY" ? 409
              : error.code === "GOAL_NOT_FOUND" ? 404 : error.code === "BODY_TOO_LARGE" ? 413 : 400;
            reply(status, { ok: false, error: String(error.message || error).slice(0, 400), code: error.code || "INVALID_GOAL" });
          }
        })();
      });
    },
  };
}
