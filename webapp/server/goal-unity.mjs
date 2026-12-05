import { unityPayload, testCases, matchesTestMode } from "./unity-protocol.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as hub from "./mcp-hub.mjs";
import { canonicalWorkdir } from "./goal-workspace.mjs";
import { readGoalRecord, updateGoalExecution, goalAttemptDirectory } from "./goal-store.mjs";
import { reviewModeResults, unityCaseCountsAgree } from "./goal-supervisor.mjs";
const terminalJobs = new Set(["completed", "succeeded", "failed", "canceled"]);

export { unityPayload } from "./unity-protocol.mjs";

function update(goal, fn) {
  const current = readGoalRecord(goal.project, goal.id);
  return updateGoalExecution(goal.project, goal.id, current.revision, fn);
}
function checkPath(info, workdir) {
  if (!info?.projectRoot || canonicalWorkdir(info.projectRoot).toLowerCase() !== canonicalWorkdir(workdir).toLowerCase()) throw new Error("Unity Editor의 실제 프로젝트가 목표 작업 폴더와 다릅니다.");
}
function idleState(state) {
  if (!state?.unity?.instance_id) throw new Error("실제 Unity Editor 연결을 확인할 수 없습니다. Unity Hub에서 대상 프로젝트를 열고 Editor의 MCP for Unity 연결을 확인하세요.");
  if (state.staleness?.is_stale !== false || state.compilation?.is_compiling !== false
    || state.compilation?.is_domain_reload_pending !== false || state.tests?.is_running !== false || state.advice?.ready_for_tools !== true) throw new Error("Unity 연결·컴파일·테스트 대기 상태를 확인할 수 없습니다. Editor가 준비된 뒤 다시 시도하세요.");
}
function runningPlayState(state) {
  const mode = state?.editor?.play_mode;
  // Coplay 10.3의 is_changing은 Unity isPlayingOrWillChangePlaymode라 정상 Play 중에도 true다.
  // 실제 실행·일시정지는 캡처 전후 모두 확인하며 준비 상태·인스턴스 검사는 별도로 유지한다.
  return mode?.is_playing === true && mode?.is_paused === false;
}
async function open(goal) {
  const session = hub.acquireServerSession("unity-coplay", goal.id);
  try {
    const resources = await session.resources();
    const info = resources.find(item => item.name === "project_info")?.uri;
    const state = resources.find(item => item.name === "editor_state")?.uri;
    if (!info || !state) throw new Error("Unity MCP에 프로젝트·Editor 상태 리소스가 없습니다. 연결 버전을 확인하세요.");
    checkPath(unityPayload(await session.read(info)), goal.plan.workdir);
    return { session, info, state };
  } catch (error) { session.release(); throw error; }
}

export async function goalUnityPreflight(goal) {
  const { session, state } = await open(goal);
  try {
    idleState(unityPayload(await session.read(state)));
    const pending = (goal.externalJobs || []).filter(job => !terminalJobs.has(job.status));
    for (const job of pending) {
      if (!job.jobId) throw new Error("이전 Unity 테스트 시작 결과가 불명확합니다. 외부 작업을 확인해야 합니다.");
      const result = unityPayload(await session.call("get_test_job", { job_id: job.jobId, wait_timeout: 0 }));
      if (!terminalJobs.has(result?.status)) throw new Error(`이전 Unity 테스트가 아직 종료되지 않았습니다: ${job.jobId}`);
    }
  } finally { session.release(); }
}

/** 사용자가 실행 중인 Game View만 캡처한다. 장면 변경·Play 시작은 하지 않는다. */
export async function captureGoalUnity(goal) {
  const { session, info, state } = await open(goal);
  try {
    const before = unityPayload(await session.read(state));
    idleState(before);
    if (!runningPlayState(before)) throw new Error("대상 Unity Editor에서 게임을 실행한 뒤 일시정지를 해제하고 화면 캡처를 눌러 주세요.");
    for (const relative of ["Temp", "Temp/VisionEngineCaptures"]) {
      try {
        const stat = fs.lstatSync(path.join(canonicalWorkdir(goal.plan.workdir), relative));
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("화면 임시 저장 경로가 링크 또는 폴더가 아닌 경로입니다.");
      } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    const response = await session.call("manage_camera", { action: "screenshot", capture_source: "game_view", include_image: true,
      max_resolution: 1280, output_folder: "Temp/VisionEngineCaptures", screenshot_file_name: `goal-${crypto.randomUUID()}.png` });
    if (response?.isError) throw new Error("Unity 실행 화면 캡처에 실패했습니다.");
    const images = response?.content?.filter(item => item.type === "image" && item.mimeType === "image/png") || [];
    if (images.length !== 1) throw new Error("Unity에서 PNG 화면 증거를 받지 못했습니다. 지원되는 MCP 버전인지 확인하세요.");
    checkPath(unityPayload(await session.read(info)), goal.plan.workdir);
    const after = unityPayload(await session.read(state));
    idleState(after);
    if (after.unity.instance_id !== before.unity.instance_id || !runningPlayState(after)) throw new Error("캡처 도중 Unity 연결 또는 실행 상태가 변경되었습니다.");
    return { base64: images[0].data, instanceId: before.unity.instance_id, capturedAt: Date.now(), source: "unity-coplay", view: "game_view", mode: "play" };
  } finally { session.release(); }
}

export async function verifyGoalUnity({ goal, task, attemptId, snapshot, signal }) {
  const startedAt = Date.now();
  const runId = crypto.randomUUID();
  const { session, info, state } = await open(goal);
  const raw = [];
  const totals = { total: 0, passed: 0, failed: 0, skipped: 0 };
  const suites = [];
  const proof = { source: "host", adapter: "unity-coplay", kind: "tests", coverage: "goal", runId, revision: snapshot.revision, startedAt, compileStatus: "unknown", status: "not_run", tests: totals };
  const capture = async (name, args) => {
    const result = await session.call(name, args);
    raw.push({ tool: name, args, at: Date.now(), result });
    return unityPayload(result);
  };
  try {
    signal.throwIfAborted();
    idleState(unityPayload(await session.read(state)));
    await capture("refresh_unity", { mode: "force", scope: "scripts", compile: "request", wait_for_ready: true });
    signal.throwIfAborted();
    const refreshed = unityPayload(await session.read(state));
    idleState(refreshed);
    // 프로젝트 경로와 최신 상태가 확인된 후 실제 테스트 실행으로 컴파일 가능 여부를 검증한다.
    checkPath(unityPayload(await session.read(info)), goal.plan.workdir);
    const modes = goal.plan.unity?.modes || ["EditMode", "PlayMode"];
    for (const mode of modes) {
      signal.throwIfAborted();
      const recordId = crypto.randomUUID();
      update(goal, current => {
        (current.externalJobs ||= []).push({ id: recordId, attemptId, server: "unity-coplay", jobId: null, mode, status: "starting", startedAt: Date.now() });
      });
      let started;
      try { started = await capture("run_tests", { mode, include_failed_tests: true, init_timeout: 120000 }); }
      catch (error) {
        if (error.unityRejected) update(goal, current => Object.assign(current.externalJobs.find(job => job.id === recordId), { status: "failed", error: error.message }));
        throw error;
      }
      if (typeof started?.job_id !== "string" || !started.job_id) throw new Error("Unity 테스트 작업 ID가 없습니다. 자동으로 재시작하지 않습니다.");
      update(goal, current => Object.assign(current.externalJobs.find(job => job.id === recordId), { jobId: started.job_id, status: "running" }));
      if (!matchesTestMode(started, mode)) throw new Error("Unity가 시작한 테스트 모드가 요청과 다릅니다.");
      let result;
      // 중단 요청 후에도 이미 실행한 테스트의 종료를 확인한다. 같은 테스트를 중복 시작하지 않는다.
      const deadline = Date.now() + 20 * 60_000;
      for (;;) {
        result = await capture("get_test_job", { job_id: started.job_id, wait_timeout: 30, include_details: true, include_failed_tests: true });
        if (result?.job_id !== started.job_id) throw new Error("Unity 테스트 작업 ID가 응답과 다릅니다.");
        update(goal, current => Object.assign(current.externalJobs.find(job => job.id === recordId), { status: result.status, updatedAt: Date.now() }));
        if (!matchesTestMode(result, mode)) throw new Error("Unity 작업 상태의 모드가 요청과 다릅니다.");
        if (terminalJobs.has(result.status)) break;
        if (Date.now() >= deadline) throw new Error("Unity 테스트 종료 확인 시간 초과. 실행 작업을 보존했으며 재시작하지 않습니다.");
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      signal.throwIfAborted();
      const summary = result?.result?.summary;
      // Coplay 10.3은 테스트가 실제로 끝나도 assertion 실패가 있으면 job.status=failed를 반환한다.
      // 유효한 집계가 있는 실패는 수정용 증거이고, 집계 누락·취소는 검증 완료가 아니다.
      if (!["completed", "succeeded", "failed"].includes(result.status) || !summary || !["total", "passed", "failed", "skipped"].every(key => Number.isSafeInteger(summary[key]) && summary[key] >= 0)
        || summary.total !== summary.passed + summary.failed + summary.skipped) throw new Error(result.error || "Unity 테스트 결과가 누락되거나 유효하지 않습니다.");
      for (const key of Object.keys(totals)) totals[key] += summary[key];
      if (!matchesTestMode(result.result, mode)) throw new Error("Unity 테스트 결과의 모드가 요청과 다릅니다.");
      const cases = testCases(result.result);
      const suite = { mode, jobId: started.job_id, status: result.status, summary, cases, exhaustive: cases.length === summary.total };
      suites.push(suite);
      if (result.status === "failed" || summary.failed > 0 || !["Passed", "Skipped", "Inconclusive"].includes(summary.resultState)) {
        proof.status = "failed";
        proof.summary = `${mode} 테스트 실패: ${JSON.stringify(result.result).slice(0, 6000)}`;
        break;
      }
    }
    checkPath(unityPayload(await session.read(info)), goal.plan.workdir);
    idleState(unityPayload(await session.read(state)));
    proof.compileStatus = "passed";
    proof.modeResults = reviewModeResults(suites, goal.plan.expectedTests);
    if (proof.status !== "failed") {
      const unverifiedModes = suites.filter(suite => suite.summary.passed === 0 || suite.summary.resultState !== "Passed" || !unityCaseCountsAgree(suite));
      proof.status = unverifiedModes.length ? "not_run" : "passed";
      if (unverifiedModes.length) proof.summary = "모드별 테스트 집계·개별 결과에서 통과 근거 부족 · " + unverifiedModes.map(suite =>
        `${suite.mode} (통과 ${suite.summary.passed}/${suite.summary.total}, ${suite.summary.resultState})`).join(", ");
    }
    proof.summary ||= `Unity 전체 선택 모드 검사: ${totals.total}개 중 통과 ${totals.passed}, 실패 ${totals.failed}, 건너뜀 ${totals.skipped}`;
    return proof;
  } catch (error) {
    if (signal.aborted || !error.unityRejected) throw error;
    proof.status = "failed";
    proof.summary = error.message;
    return proof;
  } finally {
    try {
      const directory = goalAttemptDirectory(goal.project, goal.id, attemptId);
      fs.mkdirSync(directory, { recursive: true });
      const filename = `unity-${runId}.json`;
      proof.finishedAt = Date.now();
      const content = JSON.stringify({ ...proof, taskId: task.id, attemptId, transcriptVersion: 2, suites, raw }, null, 2);
      fs.writeFileSync(path.join(directory, filename), content, { flag: "wx" });
      update(goal, current => {
        const id = `artifact-${crypto.randomUUID()}`;
        current.artifacts.push({ id, taskId: task.id, attemptId, kind: "unity_test_log", relativePath: `${goal.id}/${attemptId}/${filename}`,
          createdAt: Date.now(), sha256: crypto.createHash("sha256").update(content).digest("hex") });
        current.attempts.find(attempt => attempt.id === attemptId)?.artifactIds.push(id);
      });
    } finally { session.release(); }
  }
}
