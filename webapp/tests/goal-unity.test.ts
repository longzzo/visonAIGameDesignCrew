import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ acquire: vi.fn() }));
vi.mock("../server/mcp-hub.mjs", () => ({ acquireServerSession: mocks.acquire }));
import { goalUnityPreflight, verifyGoalUnity, unityPayload, captureGoalUnity } from "../server/goal-unity.mjs";
import { approveGoalPlan, createGoalRecord, readGoalRecord, updateGoalExecution } from "../server/goal-store.mjs";
import { snapshotGoalWorkspace } from "../server/goal-workspace.mjs";
import { createGoalRunner } from "../server/goal-runner.mjs";
import { buildGoalReport } from "../server/goal-report.mjs";
import { goalPrompt } from "../server/goal-ai.mjs";
import { reviewGoalResult } from "../server/goal-review.mjs";

const payload = (data: unknown) => ({ content: [{ type: "text", text: JSON.stringify({ success: true, data }) }] });
describe("Coplay Unity 실제 프로토콜 어댑터 (MCP 응답 모의)", () => {
  let temp: string, goal: any, session: any;
  const state = () => ({ unity: { instance_id: "test-instance" }, compilation: { is_compiling: false, is_domain_reload_pending: false }, tests: { is_running: false }, advice: { ready_for_tools: true }, staleness: { is_stale: false } });
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-goal-unity-"));
    fs.mkdirSync(path.join(temp, "workspace/projects/test"), { recursive: true }); fs.writeFileSync(path.join(temp, "workspace/projects/test/project.json"), "{}");
    fs.mkdirSync(path.join(temp, "Assets")); fs.writeFileSync(path.join(temp, "Assets/Player.cs"), "code");
    vi.stubEnv("VE_DATA_ROOT", temp);
    const draft = createGoalRecord("test", { title: "목표", objective: "검사", scope: ["Assets/Player.cs"], acceptanceCriteria: ["조건"], testPlan: ["전체 검사"], workdir: temp, unity: { modes: ["EditMode"] } });
    goal = approveGoalPlan("test", draft.id, draft.revision, draft.planHash);
    goal = updateGoalExecution("test", goal.id, goal.revision, current => { current.attempts.push({ id: "attempt-test", taskId: "task-1", artifactIds: [] } as any); });
    session = { release: vi.fn(), resources: async () => [{ name: "project_info", uri: "test://info" }, { name: "editor_state", uri: "test://state" }],
      read: vi.fn(async (uri: string) => payload(uri === "test://info" ? { projectRoot: temp } : state())),
      call: vi.fn(async (name: string) => payload(name === "run_tests" ? { job_id: "job-1", status: "running" } : name === "get_test_job" ? { job_id: "job-1", status: "completed", result: { summary: { total: 2, passed: 2, failed: 0, skipped: 0, resultState: "Passed" } } } : {})),
    };
    mocks.acquire.mockReturnValue(session);
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });
  it("승인된 Unity 계획은 검증기와 로그 연결이 모두 없어도 일반 검사로 전환하지 않는다", async () => {
    const record = await runSupervised([]);
    const edited = updateGoalExecution("test", record.id, record.revision, current => {
      for (const proof of current.evidence) delete proof.adapter;
      current.artifacts = current.artifacts.filter(item => item.kind !== "unity_test_log");
    });
    expect(() => reviewGoalResult("test", record.id, edited.revision, { decision: "accept", workspaceRevision: record.checkpoint!.revision,
      confirmed: true, played: true, notes: "검증 기록 누락" })).toThrow(/감독 보류/);
    const after = readGoalRecord("test", record.id);
    expect(after.supervisor?.findings.map(item => item.code)).toEqual(expect.arrayContaining(["unity_adapter_unverified", "artifact_missing"]));
    expect(after.userReviews).toBeUndefined();
  });

  async function runSupervised(expectedTests: string[], expectedFiles = ["Assets/Player.cs"], claimedTests: string[] = [], listNames = true, modes = ["EditMode"], summary = "코드 확인") {
    const draft = createGoalRecord("test", { ...goal.plan, unity: { ...goal.plan.unity, modes }, scope: ["Assets"], expectedTests, expectedFiles, requiresHumanReview: true });
    const approved = approveGoalPlan("test", draft.id, draft.revision, draft.planHash);
    session.call.mockImplementation(async (name: string, args: any) => {
      if (name === "run_tests") return payload({ job_id: args.mode === "PlayMode" ? "play-job" : "edit-job" });
      if (name !== "get_test_job") return payload({});
      if (args.job_id === "play-job") return payload({ job_id: "play-job", status: "succeeded", result: { mode: "PlayMode",
        summary: { total: 2, passed: 1, failed: 0, skipped: 1, resultState: "Passed" },
        results: [{ fullName: "Demo.CanJump", state: "Skipped" }, { fullName: "Demo.CanSlide", state: "Passed" }] } });
      expect(args).toMatchObject({ job_id: "edit-job", include_details: true });
      return payload({ job_id: "edit-job", status: "succeeded", result: { mode: "EditMode",
        summary: { total: 2, passed: 1, failed: 0, skipped: 1, resultState: "Passed" },
        results: listNames ? [{ fullName: "Demo.CanJump", state: "Passed" }, { fullName: "Demo.CanSlide", state: "Skipped" }] : null } });
    });
    const runner = createGoalRunner({ preflight: async () => {}, plan: async () => [{ title: "검사", scope: ["Assets"], criteria: [0] }],
      implement: async () => ({ changes: [] }), verify: verifyGoalUnity,
      review: async () => ({ verdict: "accepted", summary, claimedTests }) });
    await runner.start("test", approved.id, approved.revision);
    return runner.wait("test", approved.id);
  }
  it.each([
    ["EditMode 전체 테스트 1/2 통과", undefined],
    ["EditMode 전체 테스트 1/2 모두 통과", "mode_count_claim_conflict"],
    ["EditMode 테스트 1개 통과", undefined],
    ["EditMode 전체 테스트 2개 통과", "mode_count_claim_conflict"],
    ["EditMode 테스트 1/3 통과", "mode_count_claim_conflict"],
    ["PlayMode 전체 테스트 1/2 통과", "suite_missing"],
  ])("이번 실행의 모드별 통과 주장 대조 · %s", async (summary, code) => {
    const result = await runSupervised([], ["Assets/Player.cs"], [], true, ["EditMode"], summary);
    expect(result.supervisor?.status).toBe(code ? "hold" : "passed");
    if (code) expect(result.supervisor?.findings).toContainEqual(expect.objectContaining({ code }));
  });
  it("명시된 파일과 이름별 호스트 테스트를 검증하고 원본이 바뀌면 사용자 승인을 보류한다", async () => {
    const record = await runSupervised(["EditMode", "Demo.CanJump"]);
    expect(record.status).toBe("needs_review");
    expect(record.supervisor?.status).toBe("passed");
    const markdown = buildGoalReport(record).markdown;
    expect(markdown).toContain("EditMode · 총 2건 · 통과 1건 · 실패 0건 · 건너뜀 1건");
    expect(markdown).toContain("필수 테스트 · Demo\\.CanJump · Passed");
    for (const stage of ["review", "review_requirements", "review_quality"]) {
      const prompt = goalPrompt(stage, record, record.tasks[0], record.evidence[0]);
      const packet = JSON.parse(prompt.split("<project_data>\n")[1].split("\n</project_data>")[0]);
      expect(packet.evidence.modeResults).toEqual([{ mode: "EditMode", total: 2, passed: 1, failed: 0, skipped: 1,
        requiredCases: [{ name: "Demo.CanJump", state: "Passed" }] }]);
    }
    const artifact = record.artifacts.find(item => item.kind === "unity_test_log")!;
    const file = path.join(temp, "workspace/projects/test/goals", artifact.relativePath);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(saved.finishedAt).toBe(record.evidence[0].finishedAt);
    expect(saved.suites[0].cases[0]).toEqual({ name: "Demo.CanJump", state: "Passed" });
    fs.appendFileSync(file, "\n");
    expect(() => reviewGoalResult("test", record.id, record.revision, { decision: "accept", workspaceRevision: record.checkpoint!.revision,
      confirmed: true, played: true, notes: "검토 완료" })).toThrow(/감독 보류/);
    const after = readGoalRecord("test", record.id);
    expect(after.status).toBe("paused");
    expect(after.supervisor?.findings).toContainEqual(expect.objectContaining({ code: "artifact_hash", state: "contradicted" }));
    expect(after.userReviews).toBeUndefined();
    expect(buildGoalReport(after).supervisor).toEqual(after.supervisor);
  });
  it.each([
    ["Demo.Unrun", true, "contradicted", "test_missing"],
    ["Demo.CanSlide", true, "contradicted", "test_not_passed"],
    ["PlayMode", true, "contradicted", "suite_missing"],
    ["Demo.Unrun", false, "unverified", "test_missing"],
  ])("AI가 통과를 주장한 %s와 호스트 명단(상세 %s)을 대조한다", async (name, list, state, code) => {
    const result = await runSupervised([], ["Assets/Player.cs"], [String(name)], Boolean(list));
    expect(result.status).toBe("paused");
    expect(result.attempts).toHaveLength(1);
    expect(result.supervisor?.findings).toContainEqual(expect.objectContaining({ code, state, subject: name }));
    expect(result.tasks[0].status).toBe("pending");
  });
  it("동일 테스트의 모드별 결과가 다르면 보류 사유에 양쪽 실행 상태를 표시한다", async () => {
    const result = await runSupervised(["Demo.CanJump"], ["Assets/Player.cs"], [], true, ["EditMode", "PlayMode"]);
    const finding = result.supervisor?.findings.find(item => item.code === "test_not_passed");
    expect(result.status).toBe("paused");
    expect(finding?.detail).toContain("EditMode · Passed");
    expect(finding?.detail).toContain("PlayMode · Skipped");
    expect(buildGoalReport(result).markdown).toContain("PlayMode · Skipped");
  });
  it.each(["집계 변경", "명단 누락", "요약 삭제", "양쪽 요약 변경", "이전 기록"])("최종 승인에서 검토 AI의 모드별 근거를 원본과 대조한다 · %s", async scenario => {
    const record = await runSupervised(["Demo.CanJump"]);
    const artifact = record.artifacts.find(item => item.kind === "unity_test_log")!;
    const file = path.join(temp, "workspace/projects/test/goals", artifact.relativePath);
    const edited = updateGoalExecution("test", record.id, record.revision, current => {
      const evidence = current.evidence[0];
      if (scenario === "집계 변경") evidence.modeResults![0].passed++;
      else if (scenario === "명단 누락" || scenario === "양쪽 요약 변경") evidence.modeResults![0].requiredCases = [];
      else delete evidence.modeResults;
      if (scenario === "이전 기록" || scenario === "양쪽 요약 변경") {
        const log = JSON.parse(fs.readFileSync(file, "utf8"));
        log.modeResults = evidence.modeResults;
        const bytes = JSON.stringify(log);
        fs.writeFileSync(file, bytes);
        current.artifacts.find(item => item.id === artifact.id)!.sha256 = createHash("sha256").update(bytes).digest("hex");
      }
    });
    const accept = () => reviewGoalResult("test", record.id, edited.revision, { decision: "accept",
      workspaceRevision: record.checkpoint!.revision, confirmed: true, played: true, notes: "시험 판정" });
    if (scenario === "이전 기록") {
      expect(accept().status).toBe("completed");
      expect(buildGoalReport(edited).markdown).toContain("모드별 요약 미기록");
    }
    else {
      expect(accept).toThrow(/감독 보류/);
      const held = readGoalRecord("test", record.id);
      expect(held.supervisor?.findings).toContainEqual(expect.objectContaining({ code: "review_modes_conflict" }));
      expect(buildGoalReport(held).markdown).toContain("모드별 결과는 감독 보류 사유와 Unity 원본 로그를 확인하세요.");
    }
  });
  it("호스트 테스트 통과 후 필수 파일이 없으면 구독 리뷰 호출 전에 보류한다", async () => {
    const result = await runSupervised(["Demo.CanJump"], ["Assets/Missing.cs"]);
    expect(result.status).toBe("paused");
    expect(result.evidence[0].accepted).toBe(true);
    expect(result.attempts[0].review).toBeNull();
    expect(result.supervisor?.findings).toContainEqual(expect.objectContaining({ code: "deliverable_missing", state: "contradicted", subject: "Assets/Missing.cs" }));
    expect(buildGoalReport(result).markdown).toContain("완료 보류");
  });
  it("과거에 수용한 로그에 집계와 다른 실패 행이 있으면 필수 테스트로 지정하지 않아도 승인을 보류한다", async () => {
    const record = await runSupervised(["Demo.CanJump"]);
    const artifact = record.artifacts.find(item => item.kind === "unity_test_log")!;
    const file = path.join(temp, "workspace/projects/test/goals", artifact.relativePath);
    const log = JSON.parse(fs.readFileSync(file, "utf8"));
    log.suites[0].cases[1].state = "Failed";
    const bytes = JSON.stringify(log);
    fs.writeFileSync(file, bytes);
    const edited = updateGoalExecution("test", record.id, record.revision, current => {
      current.artifacts.find(item => item.id === artifact.id)!.sha256 = createHash("sha256").update(bytes).digest("hex");
    });
    expect(() => reviewGoalResult("test", record.id, edited.revision, { decision: "accept", workspaceRevision: record.checkpoint!.revision,
      confirmed: true, played: true, notes: "재검토" })).toThrow(/감독 보류/);
    const after = readGoalRecord("test", record.id);
    expect(after.supervisor?.findings).toContainEqual(expect.objectContaining({ state: "contradicted", code: "case_counts_conflict" }));
    expect(after.userReviews).toBeUndefined();
  });
  it.each(["suite_totals_conflict", "case_counts_conflict", "mode_jobs_missing"])("보존된 모드 기록의 %s 불일치를 찾아 최종 승인을 보류한다", async code => {
    const record = await runSupervised(["Demo.CanJump"]);
    const artifact = record.artifacts.find(item => item.kind === "unity_test_log")!;
    const file = path.join(temp, "workspace/projects/test/goals", artifact.relativePath);
    const log = JSON.parse(fs.readFileSync(file, "utf8"));
    const suite = log.suites[0];
    if (code === "suite_totals_conflict") {
      suite.summary.total++;
      suite.summary.skipped++;
      suite.exhaustive = false;
    } else if (code === "case_counts_conflict") {
      suite.cases.pop();
    } else {
      log.suites.push({ ...suite, jobId: "unlinked-job" });
    }
    const bytes = JSON.stringify(log);
    fs.writeFileSync(file, bytes);
    const edited = updateGoalExecution("test", record.id, record.revision, current => {
      current.artifacts.find(item => item.id === artifact.id)!.sha256 = createHash("sha256").update(bytes).digest("hex");
    });
    expect(() => reviewGoalResult("test", record.id, edited.revision, { decision: "accept", workspaceRevision: record.checkpoint!.revision,
      confirmed: true, played: true, notes: "재검토" })).toThrow(/감독 보류/);
    const saved = readGoalRecord("test", record.id);
    expect(saved.supervisor?.findings).toContainEqual(expect.objectContaining({ code }));
    expect(saved.userReviews).toBeUndefined();
  });
  it.each(["실행 응답 누락", "집계만 같은 다른 테스트", "다른 작업 종료", "실행 전 종료 응답", "다른 모드 시작", "종료 응답의 외부 모드 불일치", "과거 응답 시각", "검증 이후 응답", "다른 모드 요청", "다른 작업 조회 요청", "컴파일 요청 누락", "이름 필터", "어셈블리 필터", "구형 표기 필터", "요청 없는 구형 기록"])("Unity 원본 응답과 요약을 대조한다 · %s", async scenario => {
    const record = await runSupervised(["Demo.CanJump"]);
    const artifact = record.artifacts.find(item => item.kind === "unity_test_log")!;
    const file = path.join(temp, "workspace/projects/test/goals", artifact.relativePath);
    const log = JSON.parse(fs.readFileSync(file, "utf8"));
    const poll = log.raw.find((entry: { tool: string }) => entry.tool === "get_test_job");
    const response = JSON.parse(poll.result.content[0].text).data;
    if (scenario === "다른 모드 요청") log.raw.find((entry: { tool: string }) => entry.tool === "run_tests").args.mode = "PlayMode";
    if (scenario.endsWith("필터")) {
      const request = log.raw.find((entry: { tool: string }) => entry.tool === "run_tests").args;
      if (scenario === "어셈블리 필터") request.assembly_names = ["Demo"];
      else request.test_names = ["Demo.CanJump"];
      if (scenario === "구형 표기 필터") delete log.transcriptVersion;
    }
    if (scenario === "요청 없는 구형 기록") {
      delete log.transcriptVersion;
      for (const entry of log.raw) delete entry.args;
    }
    if (scenario === "다른 작업 조회 요청") poll.args.job_id = "another-job";
    if (scenario === "컴파일 요청 누락") delete log.raw[0].args.compile;
    if (scenario === "실행 응답 누락") log.raw = log.raw.filter((entry: { tool: string }) => entry.tool !== "run_tests");
    if (scenario === "집계만 같은 다른 테스트") response.result.results[0].fullName = "Demo.Other";
    if (scenario === "다른 작업 종료") response.job_id = "another-job";
    if (scenario === "실행 전 종료 응답") log.raw.reverse();
    if (scenario === "과거 응답 시각") poll.at = log.startedAt - 1;
    if (scenario === "검증 이후 응답") poll.at = log.finishedAt + 1;
    if (scenario === "다른 모드 시작") log.raw.find((entry: { tool: string }) => entry.tool === "run_tests").result = payload({ job_id: response.job_id, mode: "PlayMode" });
    if (scenario === "종료 응답의 외부 모드 불일치") response.mode = "PlayMode";
    poll.result = payload(response);
    const bytes = JSON.stringify(log);
    fs.writeFileSync(file, bytes);
    const edited = updateGoalExecution("test", record.id, record.revision, current => {
      current.artifacts.find(item => item.id === artifact.id)!.sha256 = createHash("sha256").update(bytes).digest("hex");
    });
    expect(() => reviewGoalResult("test", record.id, edited.revision, { decision: "accept", workspaceRevision: record.checkpoint!.revision,
      confirmed: true, played: true, notes: "원본 대조" })).toThrow(/감독 보류/);
    const after = readGoalRecord("test", record.id);
    if (scenario.endsWith("필터")) expect(after.supervisor?.findings).toContainEqual(expect.objectContaining({ code: "unity_scope_unverified" }));
    expect(after.supervisor?.findings).toContainEqual(expect.objectContaining({ code: "unity_transcript_unverified" }));
    expect(after.userReviews).toBeUndefined();
  });
  it("현재 실행 ID에 연결돼도 이전 시각의 Unity 작업은 승인을 보류한다", async () => {
    const record = await runSupervised(["Demo.CanJump"]);
    expect(record.supervisor?.status).toBe("passed");
    const edited = updateGoalExecution("test", record.id, record.revision, current => {
      current.externalJobs![0].startedAt = record.evidence[0].startedAt - 1;
    });
    expect(() => reviewGoalResult("test", record.id, edited.revision, { decision: "accept", workspaceRevision: record.checkpoint!.revision,
      confirmed: true, played: true, notes: "검증 구간 확인" })).toThrow(/감독 보류/);
    expect(readGoalRecord("test", record.id).supervisor?.findings).toContainEqual(expect.objectContaining({ code: "unity_job_time" }));
  });
  it("전체 검증 구간 안에서도 다른 모드의 시간대에 기록된 작업은 보류한다", async () => {
    const record = await runSupervised(["EditMode", "PlayMode"], ["Assets/Player.cs"], [], true, ["EditMode", "PlayMode"]);
    expect(record.supervisor?.status).toBe("passed");
    const edited = updateGoalExecution("test", record.id, record.revision, current => {
      const job = current.externalJobs!.find(item => item.mode === "PlayMode")!;
      job.startedAt = job.updatedAt = record.evidence[0].startedAt;
    });
    expect(() => reviewGoalResult("test", record.id, edited.revision, { decision: "accept", workspaceRevision: record.checkpoint!.revision,
      confirmed: true, played: true, notes: "모드별 시간 대조" })).toThrow(/감독 보류/);
    const result = readGoalRecord("test", record.id);
    expect(result.supervisor?.findings).toContainEqual(expect.objectContaining({ code: "unity_transcript_unverified" }));
    expect(result.supervisor?.findings).toContainEqual(expect.objectContaining({ code: "unity_response_time", subject: "PlayMode" }));
    expect(result.userReviews).toBeUndefined();
  });
  it.each(["change_journal", "unity_test_log"])("원본 대조 해시가 누락된 %s 기록은 최종 승인을 보류한다", async kind => {
    const record = await runSupervised(["Demo.CanJump"]);
    expect(record.supervisor?.status).toBe("passed");
    const edited = updateGoalExecution("test", record.id, record.revision, current => {
      delete current.artifacts.find(artifact => artifact.kind === kind)!.sha256;
    });
    expect(() => reviewGoalResult("test", record.id, edited.revision, { decision: "accept", workspaceRevision: record.checkpoint!.revision,
      confirmed: true, played: true, notes: "재검토" })).toThrow(/감독 보류/);
    const after = readGoalRecord("test", record.id);
    expect(after.supervisor?.findings).toContainEqual(expect.objectContaining({ state: "unverified", code: "artifact_hash_missing" }));
    expect(after.userReviews).toBeUndefined();
  });
  it("다른 시도에 소속된 증거 ID로 사용자가 완료할 수 없다", async () => {
    const record = await runSupervised(["Demo.CanJump"]);
    const edited = updateGoalExecution("test", record.id, record.revision, current => { current.evidence[0].attemptId = "attempt-other"; });
    expect(() => reviewGoalResult("test", record.id, edited.revision, { decision: "accept", workspaceRevision: record.checkpoint!.revision,
      confirmed: true, played: true, notes: "검토" })).toThrow(/감독 보류/);
    expect(readGoalRecord("test", record.id).supervisor?.findings).toContainEqual(expect.objectContaining({ state: "unverified", code: "proof_missing" }));
  });
  it("EditMode가 통과해도 선택한 PlayMode가 전부 건너뛰면 감독이 전체 통과를 보류한다", async () => {
    const draft = createGoalRecord("test", { ...goal.plan, limits: { maxAttempts: 1 }, unity: { modes: ["EditMode", "PlayMode"] } });
    const approved = approveGoalPlan("test", draft.id, draft.revision, draft.planHash);
    session.call.mockImplementation(async (name: string, args: any) => {
      if (name === "run_tests") return payload({ job_id: args.mode });
      if (name !== "get_test_job") return payload({});
      const ran = args.job_id === "EditMode";
      return payload({ job_id: args.job_id, status: "completed", result: { mode: args.job_id,
        summary: { total: 1, passed: ran ? 1 : 0, skipped: ran ? 0 : 1, failed: 0, resultState: ran ? "Passed" : "Skipped" } } });
    });
    const review = vi.fn();
    const runner = createGoalRunner({ preflight: async () => {}, plan: async () => [{ title: "모드 검증", scope: goal.plan.scope, criteria: [0] }],
      implement: async () => ({ changes: [] }), verify: verifyGoalUnity, review });
    await runner.start("test", approved.id, approved.revision);
    const result = await runner.wait("test", approved.id);
    expect(result.evidence[0]).toMatchObject({ status: "not_run", accepted: false });
    expect(result.supervisor?.findings).toContainEqual(expect.objectContaining({ code: "suite_not_passed", subject: "PlayMode" }));
    expect(review).not.toHaveBeenCalled();
  });
  it("실행 모드 확인 없이 화면 증거를 촬영하지 않는다", async () => {
    await expect(captureGoalUnity(goal)).rejects.toThrow(/게임을 실행/);
    expect(session.call).not.toHaveBeenCalled(); expect(session.release).toHaveBeenCalled();
  });
  it.each([false, true])("연결된 실행 중 Game View만 캡처하고 PNG 누락을 거부한다 (is_changing=%s)", async (changing) => {
    session.read.mockImplementation(async (uri: string) => payload(uri === "test://info" ? { projectRoot: temp } : { ...state(), editor: { play_mode: { is_playing: true, is_paused: false, is_changing: changing } } }));
    await expect(captureGoalUnity(goal)).rejects.toThrow(/PNG/);
    session.call.mockResolvedValue({ content: [{ type: "image", mimeType: "image/png", data: "test-image" }] });
    expect(await captureGoalUnity(goal)).toMatchObject({ source: "unity-coplay", mode: "play", base64: "test-image" });
    expect(session.call).toHaveBeenLastCalledWith("manage_camera", expect.objectContaining({ action: "screenshot", capture_source: "game_view", output_folder: "Temp/VisionEngineCaptures" }));
  });
  it("임시 저장 폴더가 외부 링크이면 캡처 도구를 호출하지 않는다", async () => {
    session.read.mockImplementation(async (uri: string) => payload(uri === "test://info" ? { projectRoot: temp } : { ...state(), editor: { play_mode: { is_playing: true, is_paused: false, is_changing: false } } }));
    fs.symlinkSync(os.tmpdir(), path.join(temp, "Temp"), "junction");
    await expect(captureGoalUnity(goal)).rejects.toThrow(/임시 저장 경로/);
    expect(session.call).not.toHaveBeenCalled();
  });
  it("준비 표시가 true여도 실제 Editor 정보가 없으면 구독 실행 전에 막는다", async () => {
    session.read.mockImplementation(async (uri: string) => payload(uri === "test://info" ? { projectRoot: temp } : { unity: { instance_id: null }, advice: { ready_for_tools: true } }));
    await expect(goalUnityPreflight(goal)).rejects.toThrow(/확인할 수 없/);
    expect(session.call).not.toHaveBeenCalled(); expect(session.release).toHaveBeenCalled();
  });
  it("연결 프로젝트가 다르면 도구를 실행하지 않는다", async () => {
    session.read.mockResolvedValue(payload({ projectRoot: os.tmpdir() }));
    await expect(goalUnityPreflight(goal)).rejects.toThrow(/다릅니다/);
    expect(session.call).not.toHaveBeenCalled();
  });
  it("실제 호출 순서·작업 ID·검사 숫자·원본 응답 산출물을 연결한다", async () => {
    const result = await verifyGoalUnity({ goal, task: { id: "task-1" }, attemptId: "attempt-test", snapshot: snapshotGoalWorkspace(goal.plan), signal: new AbortController().signal });
    expect(result).toMatchObject({ source: "host", status: "passed", compileStatus: "passed", tests: { total: 2, passed: 2 } });
    expect(session.call.mock.calls.map((call: any) => call[0])).toEqual(["refresh_unity", "run_tests", "get_test_job"]);
    const stored = readGoalRecord("test", goal.id);
    expect(stored.externalJobs?.[0]).toMatchObject({ jobId: "job-1", status: "completed" });
    expect(stored.artifacts[0].kind).toBe("unity_test_log"); expect(session.release).toHaveBeenCalledTimes(1);
  });
  it("시작 결과 누락은 중복 시작하지 않는다", async () => {
    session.call.mockImplementation(async (name: string) => payload(name === "run_tests" ? { status: "running" } : {}));
    await expect(verifyGoalUnity({ goal, task: { id: "task-1" }, attemptId: "attempt-test", snapshot: snapshotGoalWorkspace(goal.plan), signal: new AbortController().signal })).rejects.toThrow(/작업 ID/);
    expect(session.call.mock.calls.filter((call: any) => call[0] === "run_tests")).toHaveLength(1);
    expect(readGoalRecord("test", goal.id).externalJobs?.[0].status).toBe("starting");
    expect(session.release).toHaveBeenCalledTimes(1);
  });
  it("실제 Coplay succeeded 작업을 종료로 인식하고 결과를 검증한다", async () => {
    session.call.mockImplementation(async (name: string) => payload(name === "run_tests" ? { job_id: "job-1" } : name === "get_test_job" ? { job_id: "job-1", status: "succeeded", result: { summary: { total: 6, passed: 6, failed: 0, skipped: 0, resultState: "Passed" } } } : {}));
    const result = await verifyGoalUnity({ goal, task: { id: "task-1" }, attemptId: "attempt-test", snapshot: snapshotGoalWorkspace(goal.plan), signal: new AbortController().signal });
    expect(result).toMatchObject({ status: "passed", tests: { total: 6, passed: 6 } });
    expect(session.call.mock.calls.filter((call: any) => call[0] === "get_test_job")).toHaveLength(1);
    const updated = readGoalRecord("test", goal.id);
    session.call.mockClear(); await goalUnityPreflight(updated); expect(session.call).not.toHaveBeenCalled();
  });
  it.each([
    [{ total: 6, passed: 1, failed: 5, skipped: 0, resultState: "Failed(Child)" }],
    [{ total: 6, passed: 6, failed: 0, skipped: 0, resultState: "Passed" }],
  ])("Coplay failed 작업은 유효한 집계가 있어도 통과 처리하지 않는다: %j", async (summary) => {
    session.call.mockImplementation(async (name: string) => payload(name === "run_tests" ? { job_id: "job-1" } : name === "get_test_job" ? { job_id: "job-1", status: "failed", result: { summary } } : {}));
    const result = await verifyGoalUnity({ goal, task: { id: "task-1" }, attemptId: "attempt-test", snapshot: snapshotGoalWorkspace(goal.plan), signal: new AbortController().signal });
    expect(result.status).toBe("failed"); expect(result.tests).toMatchObject({ total: summary.total, failed: summary.failed });
  });
  it.each([
    [["Passed", "Failed"], "not_run"],
    [["Skipped"], "not_run"],
    [["Passed", "Passed", "Passed"], "not_run"],
    [["Passed"], "passed"],
  ] as const)("같은 이름을 포함한 세부 상태 %j와 통과 집계 2개를 대조한다", async (states, expected) => {
    const summary = { total: 2, passed: 2, failed: 0, skipped: 0, resultState: "Passed" };
    const results = states.map(state => ({ fullName: "Demo.Repeated", state }));
    session.call.mockImplementation(async (name: string) => payload(name === "run_tests" ? { job_id: "job-1" } :
      name === "get_test_job" ? { job_id: "job-1", status: "completed", result: { summary, results } } : {}));
    const proof = await verifyGoalUnity({ goal, task: { id: "task-1" }, attemptId: "attempt-test",
      snapshot: snapshotGoalWorkspace(goal.plan), signal: new AbortController().signal });
    expect(proof.status).toBe(expected);
  });
  it("집계 없는 failed 작업은 테스트 실패 증거로 꾸미지 않는다", async () => {
    session.call.mockImplementation(async (name: string) => payload(name === "run_tests" ? { job_id: "job-1" } : name === "get_test_job" ? { job_id: "job-1", status: "failed", error: "통신 종료" } : {}));
    await expect(verifyGoalUnity({ goal, task: { id: "task-1" }, attemptId: "attempt-test", snapshot: snapshotGoalWorkspace(goal.plan), signal: new AbortController().signal })).rejects.toThrow(/통신 종료/);
  });
  it("Editor 미연결 원인을 Hub와 구분해 안내한다", () => {
    expect(() => unityPayload({ content: [{ type: "text", text: JSON.stringify({ success: false, error: "No Unity Editor instances found. Please ensure Unity is running with MCP for Unity bridge." }) }] })).toThrow(/Hub만 실행하면 연결되지/);
  });
  it.each([
    [{ total: 0, passed: 0, failed: 0, skipped: 0, resultState: "Passed" }, "not_run"],
    [{ total: 2, passed: 1, failed: 1, skipped: 0, resultState: "Failed" }, "failed"],
  ])("테스트 0개 또는 실제 실패를 통과로 처리하지 않는다: %j", async (summary, expected) => {
    session.call.mockImplementation(async (name: string) => payload(name === "run_tests" ? { job_id: "job-1" } : name === "get_test_job" ? { job_id: "job-1", status: "completed", result: { summary } } : {}));
    const result = await verifyGoalUnity({ goal, task: { id: "task-1" }, attemptId: "attempt-test", snapshot: snapshotGoalWorkspace(goal.plan), signal: new AbortController().signal });
    expect(result.status).toBe(expected);
  });
});
