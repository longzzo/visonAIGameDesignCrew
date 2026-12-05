import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifySimpleRequest } from "../shared/simple-routing.mjs";
import { runDevMeeting, runSubscriptionAgent, runSubscriptionTask } from "../server/dev-provider.mjs";
import { withinModelRequest, markSimpleRequest, observeSubscriptionRun, getAllocation, getRunHistory, getSimpleRequestHistory, saveAllocation } from "../server/subscription-allocation.mjs";
import { setSubscriptionSettings } from "../server/subscription-policy.mjs";

const spies = vi.hoisted(() => ({ status: vi.fn(), claude: vi.fn(), spawn: vi.fn(), fetch: vi.fn() }));
vi.mock("../server/subscription-agents.mjs", () => ({
  getSubscriptionStatus: spies.status, runClaudeSubscription: spies.claude,
  withSubscriptionSlot: (work: () => unknown) => work(), subscriptionEnvironment: () => ({}),
}));
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), spawn: spies.spawn }));
vi.mock("../server/readiness.mjs", () => ({ resolveCodexWorkdir: () => ({ dir: process.env.VE_DATA_ROOT, exists: true, writable: true }) }));

const input = { agentId: "scenario", task: "다음 내용을 요약해줘: 공개 예제 2개를 정리했다.", routing: { taskKind: "summarize" as const } };
const tag = "qwen3.5:4b";
const nvidiaBase = "https://integrate.api.nvidia.com/v1";
const nvidiaModel = "test-public/model";
const json = (data: unknown, status = 200) => ({ ok: status === 200, status, json: async () => data });

describe("읽기 전용 소형 작업의 첫 호출", () => {
  let temp: string;
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-simple-route-"));
    vi.stubEnv("VE_DATA_ROOT", temp);
    vi.stubEnv("OPENCLAW_CONFIG_PATH", path.join(temp, "fixture.json"));
    vi.stubEnv("NVIDIA_API_KEY", "");
    vi.stubGlobal("fetch", spies.fetch);
    vi.resetAllMocks();
    spies.status.mockResolvedValue({ claude: { subscription: true }, codex: { subscription: true } });
    spies.claude.mockResolvedValue({ ok: true, final: "구독 응답", actualModel: "fixture-claude" });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fs.rmSync(temp, { recursive: true, force: true });
  });

  it("구독이 연결돼도 하위 작업은 부모의 구독 금지를 해제하지 못한다", async () => {
    const invoke = vi.fn(async () => ({final:"mock only"}));
    await withinModelRequest(async () => {
      markSimpleRequest("art","summarize",false);
      await Promise.all(["claude","codex"].map(provider => withinModelRequest(async () => {
        markSimpleRequest("review","summarize",true);
        await expect(observeSubscriptionRun({provider},invoke)).rejects.toThrow("하위 작업");
      })));
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(getSimpleRequestHistory()[0]).toMatchObject({calls:0,subscriptionCalls:0,blockedSubscriptionAttempts:2});
    expect(getRunHistory()).toHaveLength(0);
    await withinModelRequest(async () => {
      markSimpleRequest("art","summarize",true);
      await observeSubscriptionRun({provider:"claude"},invoke);
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    noSubscription();
  });

  it("이미지 요약은 비전 가중치를 확인하고 첨부 픽셀만 로컬로 전달한다", async () => {
    expect(classifySimpleRequest("이 사진에 뭐가 보여?", true)).toBe("summarize");
    expect(classifySimpleRequest("첨부한 이미지를 설명해 주세요", true)).toBe("summarize");
    const direction = "첨부한 이미지에서 화살표 끝은 왼쪽 또는 오른쪽 중 어느 쪽인지 설명해줘";
    expect(classifySimpleRequest(direction, true)).toBe("summarize");
    expect(classifySimpleRequest(direction)).toBeNull();
    expect(classifySimpleRequest(direction + ". 이어서 코드를 수정해줘", true)).toBeNull();
    expect(classifySimpleRequest("이 사진에 뭐가 보여?")).toBeNull();
    expect(classifySimpleRequest("이 사진에 뭐가 보여? 이어서 게임을 구현해줘", true)).toBeNull();
    expect(classifySimpleRequest("첨부 자료를 요약해 줘: 검토 번호와 그림의 왼쪽 도형을 적어줘.", true)).toBe("summarize");
    expect(classifySimpleRequest("첨부한 자료로 게임을 구현해 줘", true)).toBeNull();
    expect(classifySimpleRequest("이미지를 요약해줘")).toBe("summarize");
    const request = { ...input, attachments: { images: [{ path: "ignored.png", mime: "image/png", data: "YWJjZA==" }] } };
    local();
    await expect(runSubscriptionAgent(request)).rejects.toThrow("이미지 입력");
    noSubscription();
    local({ capabilities: ["completion", "vision"] });
    await runSubscriptionAgent(request);
    const chats = spies.fetch.mock.calls.filter(([url]) => url.endsWith("/api/chat"));
    expect(chats).toHaveLength(1);
    expect(JSON.parse(chats[0][1].body).messages.at(-1).images).toEqual(["YWJjZA=="]);
    expect(getRunHistory()[0]).toMatchObject({ provider: "ollama", permission: "read-only" });
    noSubscription();
  });

  function local(override = {}, installed = tag, content = "요약 2개") {
    spies.fetch.mockImplementation(async (url: string) => {
      if (url.endsWith("/api/tags")) return json({ models: [{ name: installed }] });
      if (url.endsWith("/api/show")) return json({ details: { format: "gguf" }, capabilities: ["completion"], ...override });
      if (url.endsWith("/api/chat")) return json({ model: installed, done: true, done_reason: "stop", message: { content }, eval_count: 5 });
      throw new Error("예상 외 주소");
    });
  }
  function nvidia(baseUrl = nvidiaBase, apiKey = "fixture-token", id = nvidiaModel) {
    fs.writeFileSync(process.env.OPENCLAW_CONFIG_PATH!, JSON.stringify({ models: { providers: {
      nvidia: { baseUrl, apiKey, models: [{ id }] },
    } } }));
    setSubscriptionSettings({ simpleLocalEnabled: false, apiFallbackEnabled: true, apiFallbackModel: "nvidia/" + nvidiaModel });
    spies.fetch.mockResolvedValue(json({ model: id, choices: [{ message: { content: "태그 2개" }, finish_reason: "stop" }], usage: { total_tokens: 6 } }));
  }
  it.each(["subscription", "ollama"] as const)("공개 평가 재시도 중 역할이 %s 전용이면 전송을 중단한다", async (simpleProvider) => {
    nvidia();
    saveAllocation({ ...getAllocation(), assignments: { scenario: { provider: "claude", simpleProvider } } }, 0);
    await expect(runSubscriptionAgent({ ...input, routing: { ...input.routing, nvidiaEvaluation: true, evaluationRetry: true } })).rejects.toThrow("역할 설정");
    expect(spies.fetch).not.toHaveBeenCalled();
    noSubscription();
  });

  function noSubscription() {
    expect(spies.status).not.toHaveBeenCalled();
    expect(spies.claude).not.toHaveBeenCalled();
    expect(spies.spawn).not.toHaveBeenCalled();
  }

  it("문서 첨부 요약에서 로컬 모델에 본문을 전달하고 구독과 외부 평가 호출을 생략한다", async () => {
    local();
    const task = "첨부된 자료를 요약해 줘";
    const source = "파수꾼의 예고 시간은 55틱이다.";
    const request = { agentId: "scenario", task: task + "\n" + source, attachments: { images: [] },
      routing: { taskKind: classifySimpleRequest(task)!, nvidiaEvaluation: true } };
    expect(request.routing.taskKind).toBe("summarize");
    expect((await runSubscriptionAgent(request)).route).toEqual(["ollama"]);
    const chat = spies.fetch.mock.calls.find(([url]) => url.endsWith("/api/chat"));
    expect(JSON.parse(chat![1].body).messages[1].content).toContain(source);
    spies.fetch.mockClear();
    nvidia();
    await expect(runSubscriptionAgent(request)).rejects.toThrow("[AI_PAUSED]");
    expect(spies.fetch).not.toHaveBeenCalled();
    noSubscription();
  });

  it("건강한 구독 2개가 있어도 최초 채팅과 개발 텍스트 요청을 로컬에서 처리한다", async () => {
    local();
    for (const run of [runSubscriptionAgent, runSubscriptionTask]) {
      const output = await run(input);
      expect(output).toMatchObject({ execution: { requestCounts: { calls: 1, subscriptionCalls: 0 } } });
      expect(output).toMatchObject({ ok: true, engine: "ollama-local-direct", fallback: false, route: ["ollama"], final: "요약 2개" });
    }
    expect(getRunHistory()).toHaveLength(2);
    expect(getRunHistory()[0]).toMatchObject({ provider: "ollama", requestedModel: tag, actualModel: tag, fallback: false, permission: "text-only" });
    expect(JSON.stringify(getRunHistory())).not.toContain(input.task);
    const receipts = getSimpleRequestHistory();
    expect(receipts).toHaveLength(2);
    expect(receipts.every(row => row.subscriptionAllowed === false && row.calls === 1 && row.subscriptionCalls === 0 && row.status === "completed")).toBe(true);
    expect(JSON.stringify(receipts)).not.toContain(input.task);
    expect(spies.fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/api/tags", "/api/show", "/api/chat", "/api/tags", "/api/show", "/api/chat"]);
    noSubscription();
  });

  it("배치 정보가 없는 자동 개발 요약도 첫 호출부터 로컬에서 처리한다", async () => {
    local();
    const result = await runSubscriptionTask({ agentId: input.agentId, task: input.task });
    expect(result).toMatchObject({ textOnly: true, engine: "ollama-local-direct" });
    expect(getSimpleRequestHistory()).toEqual([expect.objectContaining({ calls: 1, subscriptionCalls: 0 })]);
    noSubscription();
  });

  it("구현 요청은 오래된 단순 작업 표식이 있어도 구현 목표로 보내고 모델을 호출하지 않는다", async () => {
    const task = "게임에 보스 공격 예고를 구현해줘";
    for (const routing of [undefined, input.routing]) {
      await expect(runSubscriptionTask({ agentId: input.agentId, task, routing })).rejects.toThrow("구현 목표 초안");
      await expect(runDevMeeting({ leadId: input.agentId, task, routing })).rejects.toThrow("구현 목표 초안");
    }
    expect(spies.fetch).not.toHaveBeenCalled();
    expect(getRunHistory()).toHaveLength(0);
    noSubscription();
  });

  it("팀 메모 정리와 실제 파일 변경 지시를 구분한다", () => {
    expect(classifySimpleRequest("리터치 수정 내역을 정리해줘")).toBe("summarize");
    expect(classifySimpleRequest("아래 검토 의견에서 수정 요청만 추려 주세요")).toBe("extract");
    for (const task of ["폴더를 정리해줘", "회의록에서 할 일만 뽑아줘 그리고 구현해줘", "테스트를 실행하고 결과를 정리해줘"]) {
      expect(classifySimpleRequest(task)).toBeNull();
    }
  });

  it.each(["이 보고서에서 키워드를 추출해 주세요: 예고 시간, 공격 간격", "회의록에서 할 일만 뽑아줘\n내일 시안 검토"])("로컬 실패 후에도 구독에 전달하지 않는다 · %s", async task => {
    const taskKind = classifySimpleRequest(task);
    expect(taskKind).toBe("extract");
    const request = { agentId: input.agentId, task, routing: { taskKind: taskKind! } };
    local();
    expect((await runSubscriptionAgent(request)).route).toEqual(["ollama"]);
    spies.fetch.mockResolvedValue(json({ models: [] }));
    await expect(runSubscriptionAgent(request)).rejects.toThrow("[AI_PAUSED]");
    expect(getSimpleRequestHistory()).toContainEqual(expect.objectContaining({ calls: 0, subscriptionCalls: 0, status: "paused", taskKind: "extract", routeBlocks: expect.arrayContaining(["local_unavailable"]) }));
    const dir = path.join(temp, "workspace", "simple-model-requests");
    const records = fs.readdirSync(dir).map(name => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
    expect(records).toContainEqual(expect.objectContaining({ status: "failed", stopReason: "model-unavailable-before-call", calls: 0, subscriptionCalls: 0 }));
    noSubscription();
  });

  it.each([
    ["이번 변경 로그를 요약해줘", "변경 로그를 요약해줘", "변경 로그를 요약해주는 기능을 구현해줘", "summarize"],
    ["패치 노트의 오탈자만 고쳐줘", "이 문구 맞춤법을 교정해 주세요", "공지 오타를 고쳐주고 파일에 저장해줘", "format"],
    ["회의록에서 결정 사항만 추출해줘", "이 회의록에서 결정사항만 추출해 주세요", "회의록에서 결정사항만 추출하고 파일에 반영해줘", "extract"],
  ])("제작 기록의 읽기 전용 지시를 첫 호출부터 분리한다 · %s", async (first, second, compound, kind) => {
    for (const directive of [first, second]) expect(classifySimpleRequest(directive)).toBe(kind);
    expect(classifySimpleRequest(compound)).toBeNull();
    const task = first + ": 공격 예고 색상을 노랑으로 변경";
    local();
    expect((await runSubscriptionTask({ agentId: "art", task })).route).toEqual(["ollama"]);
    spies.fetch.mockResolvedValue(json({models:[]}));
    await expect(runSubscriptionTask({ agentId: "art", task })).rejects.toThrow("[AI_PAUSED]");
    expect(getSimpleRequestHistory().map(row=>row.subscriptionCalls)).toEqual([0,0]);
    noSubscription();
  });

  it("표 형식 변환은 자동 배정으로 로컬을 쓰고 로컬이 없으면 구독 없이 대기한다", async () => {
    const task = "아래 밸런스 표를 JSON으로 바꿔줘: 체력 120, 피해 12";
    expect(classifySimpleRequest(task)).toBe("format");
    expect(classifySimpleRequest("이 목록을 CSV 형식으로 변환해 주세요")).toBe("format");
    expect(classifySimpleRequest("이 에셋 대장을 CSV 형식으로 변환해 주세요")).toBe("format");
    expect(classifySimpleRequest("3D 모델 목록에 태그를 붙여줘")).toBe("tag");
    expect(classifySimpleRequest("이번 리터치 수정 이력을 짧게 요약해 줘")).toBe("summarize");
    expect(classifySimpleRequest("VFX 목록을 분류하고 새 이펙트를 구현해줘")).toBeNull();
    expect(classifySimpleRequest("이 표를 JSON으로 바꿔주는 프로그램을 구현해줘")).toBeNull();
    local();
    await expect(runSubscriptionTask({ agentId: input.agentId, task })).rejects.toThrow("JSON 형식");
    expect(JSON.parse(spies.fetch.mock.calls.find(([url]) => url.endsWith("/api/chat"))![1].body).format).toBe("json");
    local({}, tag, '{"체력":120,"피해":12}');
    expect((await runSubscriptionTask({ agentId: input.agentId, task })).engine).toBe("ollama-local-direct");
    spies.fetch.mockResolvedValue(json({ models: [] }));
    await expect(runSubscriptionTask({ agentId: input.agentId, task })).rejects.toThrow("[AI_PAUSED]");
    expect(getSimpleRequestHistory()).toContainEqual(expect.objectContaining({ taskKind: "format", calls: 0, subscriptionCalls: 0, status: "paused" }));
    noSubscription();
  });

  it("개발 회의에 명시된 단순 작업은 계획·구현·리뷰를 시작하지 않고 한 번만 종료한다", async () => {
    local();
    const onStep = vi.fn();
    const output = await runDevMeeting({ ...input, leadId: input.agentId, onStep });
    const done = onStep.mock.calls.map(([event]) => event).filter(event => event.kind === "done");
    expect(done).toHaveLength(1);
    expect(output).toMatchObject({ ok: true, kind: "done", implementation: "read_only", verification: "not_run", final: "요약 2개" });
    noSubscription();
  });

  it("본문에 있는 줄 수는 요청 조건으로 오인하지 않는다", async () => {
    local();
    const result = await runSubscriptionAgent({...input, task:"메모를 요약해줘: 두 줄로 요약해줘"});
    expect(result.ok).toBe(true);
    expect(result).not.toHaveProperty("lineCheck");
    noSubscription();
  });

  it("숫자로 요청한 줄 수가 틀리면 답변을 보존하고 재호출하지 않는다", async () => {
    local();
    const result = await runSubscriptionAgent({...input, task:"메모를 4줄로 요약해줘: 내부 검토"});
    expect(result).toMatchObject({ok:false,lineCheck:{expected:4,actual:1}});
    expect(result.final).toContain("요약 2개");
    expect(getSimpleRequestHistory()[0]).toMatchObject({calls:1,subscriptionCalls:0,failedCalls:0});
    noSubscription();
  });

  it("엔진과 라우팅을 생략한 개발 회의도 아트 반려 요약을 하위 구독 작업 없이 처리한다", async () => {
    local();
    const task = "이 반려 사유를 세 줄로 요약해줘: 손잡이 높이를 0.7로 줄여 주세요.";
    const output = await runDevMeeting({ leadId: "art", task });
    expect(output).toMatchObject({ ok: false, implementation: "read_only", verification: "not_run",
      responseStatus: "incomplete", lineCheck: {expected:3, actual:1} });
    expect(getSimpleRequestHistory()[0]).toMatchObject({status:"failed", calls:1, failedCalls:0, subscriptionCalls:0});
    expect(getRunHistory().map(run => run.provider)).toEqual(["ollama"]);
    spies.fetch.mockResolvedValue(json({ models: [] }));
    await expect(runDevMeeting({ leadId: "art", task })).rejects.toThrow("[AI_PAUSED]");
    noSubscription();
  });

  it("설치 안 됐거나 호스팅·임베딩 모델이면 중지하고 구독·유료 제공자를 부르지 않는다", async () => {
    setSubscriptionSettings({ apiFallbackEnabled: true, apiFallbackModel: "github/billable" });
    for (const result of [{ remote_model: "hosted" }, { remote_host: "elsewhere" }, { capabilities: ["embedding"] }]) {
      local(result);
      await expect(runSubscriptionAgent(input)).rejects.toThrow("[AI_PAUSED]");
    }
    spies.fetch.mockResolvedValue(json({ models: [] }));
    await expect(runSubscriptionAgent(input)).rejects.toThrow("[AI_PAUSED]");
    expect(spies.fetch.mock.calls.some(([url]) => url.endsWith("/api/chat") || !url.startsWith("http://127.0.0.1:11434/"))).toBe(false);
    noSubscription();
  });

  it("로컬 실행 중단이나 잘린 출력은 응답 완료로 기록하거나 구독에 재전송하지 않는다", async () => {
    spies.fetch.mockResolvedValueOnce(json({ models: [{ name: tag }] }))
      .mockResolvedValueOnce(json({ details: { format: "gguf" } }))
      .mockResolvedValueOnce(json({ done: true, done_reason: "length", message: { content: "부분" } }));
    await expect(runSubscriptionAgent(input)).rejects.toThrow("[AI_PAUSED]");
    expect(getRunHistory()[0].status).toBe("failed");
    spies.fetch.mockClear();
    await expect(runSubscriptionAgent({ ...input, signal: AbortSignal.abort() })).rejects.toThrow(/중단/);
    expect(spies.fetch).not.toHaveBeenCalled();
    noSubscription();
  });

  it("사용자가 공개 평가를 확인한 요청만 키·등록 모델을 사용해 공식 NVIDIA로 보낸다", async () => {
    nvidia();
    const result = await runSubscriptionAgent({ ...input, routing: { taskKind: "tag", nvidiaEvaluation: true } });
    expect(result).toMatchObject({ engine: "nvidia-api-direct", fallback: false, route: ["nvidia"], final: "태그 2개", execution: { actualModel: nvidiaModel, usage: { total_tokens: 6 } } });
    expect(spies.fetch).toHaveBeenCalledOnce();
    const [url, request] = spies.fetch.mock.calls[0];
    expect(url).toBe(nvidiaBase + "/chat/completions");
    expect(request.redirect).toBe("error");
    const body = JSON.parse(request.body);
    expect(body).toMatchObject({ model: nvidiaModel, max_tokens: 2048 });
    expect(body).not.toHaveProperty("tools");
    expect(body.messages).toHaveLength(2);
    expect(body.messages[1].content).toBe(input.task);
    expect(JSON.stringify(getRunHistory())).not.toContain("fixture-token");
    noSubscription();
  });

  it("공개 평가의 비정상 본문을 실패로 기록하고 텍스트 조각 응답은 원문대로 결합한다", async () => {
    nvidia();
    const request = { ...input, routing: { ...input.routing, nvidiaEvaluation: true } };
    const answer = (content: unknown) => json({ choices: [{ message: { content }, finish_reason: "stop" }] });
    spies.fetch.mockResolvedValueOnce(answer({ text: "형식 오류" }));
    await expect(runSubscriptionAgent(request)).rejects.toThrow("[AI_PAUSED]");
    expect(getRunHistory()[0].status).toBe("failed");
    expect(getSimpleRequestHistory()[0]).toMatchObject({ calls: 1, subscriptionCalls: 0 });
    spies.fetch.mockResolvedValueOnce(answer([{ type: "text", text: "문서" }, { type: "text", text: " 요약" }]));
    expect((await runSubscriptionAgent(request)).final).toBe("문서 요약");
    noSubscription();
  });

  it.each([true, false])("GPU 오류 후 CPU 재시도의 성공 여부(%s)와 실제 호출 두 건을 각각 기록한다", async success => {
    spies.fetch.mockResolvedValueOnce(json({ models: [{ name: tag }] }))
      .mockResolvedValueOnce(json({ details: { format: "gguf" } }))
      .mockResolvedValueOnce(json({ error: "GPU error" }, 500))
      .mockResolvedValueOnce(success ? json({ message: { content: "요약" }, done: true }) : json({ error: "CPU error" }, 500));
    if (success) expect((await runSubscriptionAgent(input)).final).toBe("요약");
    else await expect(runSubscriptionAgent(input)).rejects.toThrow("[AI_PAUSED]");
    const calls = spies.fetch.mock.calls.filter(([url]) => url.endsWith("/api/chat"));
    expect(calls.map(([, request]) => JSON.parse(request.body).options.num_gpu)).toEqual([undefined, 0]);
    expect(getRunHistory().map(row => row.status)).toEqual([success ? "completed" : "failed", "failed"]);
    expect(getSimpleRequestHistory()[0]).toMatchObject({ calls: 2, failedCalls: success ? 1 : 2, subscriptionCalls: 0 });
    noSubscription();
  });

  it("로컬 응답 형식 오류와 중단 표시는 통과시키지 않고 구독 호출도 하지 않는다", async () => {
    for (const [content, done_reason] of [[{ text: "중첩 객체" }, "stop"], ["부분 응답", "cancelled"]]) {
      spies.fetch.mockResolvedValueOnce(json({ models: [{ name: tag }] }))
        .mockResolvedValueOnce(json({ details: { format: "gguf" } }))
        .mockResolvedValueOnce(json({ message: { content }, done: true, done_reason }));
      await expect(runSubscriptionAgent(input)).rejects.toThrow("[AI_PAUSED]");
      expect(getRunHistory()[0].status).toBe("failed");
      expect(getSimpleRequestHistory()[0]).toMatchObject({ calls: 1, subscriptionCalls: 0 });
    }
    noSubscription();
  });

  it("공개 평가 확인 없는 요청, 자격증명, 연락처, 사설 호스트, 키/모델 누락은 전송 전에 중지한다", async () => {
    nvidia();
    await expect(runSubscriptionAgent(input)).rejects.toThrow(/확인/);
    const routing = { taskKind: "extract" as const, nvidiaEvaluation: true };
    for (const task of ["문의 test@example.invalid", "Authorization: Bearer fixturesecret", "api_key=fake_test"]) {
      await expect(runSubscriptionAgent({ ...input, task, routing })).rejects.toThrow(/개인정보/);
    }
    for (const args of [["https://example.invalid/v1"], [nvidiaBase, ""], [nvidiaBase, "fixture", "a-different-model"]]) {
      nvidia(...args);
      await expect(runSubscriptionAgent({ ...input, routing })).rejects.toThrow("[AI_PAUSED]");
    }
    expect(spies.fetch).not.toHaveBeenCalled();
    noSubscription();
  });

  it("정중한 한국어 요약도 첫 요청을 NVIDIA에서 처리하고 429 뒤 구독 호출을 0회로 유지한다", async () => {
    nvidia();
    const task = "이 회의록을 세 줄로 요약 부탁해요: 공개 평가 예제";
    spies.fetch.mockResolvedValueOnce(json({model:nvidiaModel,choices:[{message:{content:"첫 줄\r\n\r\n둘째 줄\n셋째 줄"},finish_reason:"stop"}]}));
    const request = { agentId: "scenario", task, routing: { nvidiaEvaluation: true } };
    expect((await runSubscriptionTask(request)).route).toEqual(["nvidia"]);
    spies.fetch.mockResolvedValueOnce(json({}, 429));
    await expect(runSubscriptionTask(request)).rejects.toThrow(/429/);
    expect(spies.fetch).toHaveBeenCalledTimes(2);
    const receipts = getSimpleRequestHistory();
    expect(receipts).toHaveLength(2);
    for (const receipt of receipts) expect(receipt).toMatchObject({ calls: 1, subscriptionCalls: 0 });
    expect(receipts.map(receipt => receipt.status).sort()).toEqual(["completed", "failed"]);
    noSubscription();
  });
  it("NVIDIA 429 뒤에 비싼 경로로 전환하지 않는다", async () => {
    nvidia();
    spies.fetch.mockResolvedValue(json({}, 429));
    await expect(runSubscriptionAgent({ ...input, routing: { taskKind: "tag", nvidiaEvaluation: true } })).rejects.toThrow(/429/);
    expect(spies.fetch).toHaveBeenCalledOnce();
    noSubscription();
  });

  it("동시에 들어온 같은 역할의 요약은 각각 호출 1번으로 독립 집계한다", async () => {
    local();
    const outputs = await Promise.all([runSubscriptionTask(input), runSubscriptionTask(input)]);
    const entries = getRunHistory();
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map(row => row.requestId)).size).toBe(2);
    for (const output of outputs) expect(entries).toContainEqual(expect.objectContaining({
      requestId: output.execution.requestId, callNumber: 1, provider: "ollama",
    }));
    noSubscription();
  });
  it("구독 실패 후 전환하는 동안 다른 로컬 요청의 호출과 실패를 분리한다", async () => {
    local();
    setSubscriptionSettings({ localFallbackEnabled: true });
    saveAllocation({ ...getAllocation(), assignments: {
      scenario: { provider: "claude", simpleProvider: "subscription", allowFallback: true },
    } }, 0);
    spies.status.mockResolvedValue({ claude: { subscription: true }, codex: { subscription: false } });
    let signalEntered!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { signalEntered = resolve; });
    const waiting = new Promise<void>(resolve => { release = resolve; });
    spies.claude.mockImplementationOnce(async () => {
      signalEntered();
      await waiting;
      throw new Error("quota exceeded");
    });
    const switching = runSubscriptionAgent(input);
    await entered;
    const direct = await runSubscriptionAgent({ ...input, agentId: "art" }).finally(release);
    const recovered = await switching;
    expect(direct.execution.requestCounts).toEqual({ calls: 1, subscriptionCalls: 0, failedCalls: 0 });
    expect(recovered.execution.requestCounts).toEqual({ calls: 2, subscriptionCalls: 1, failedCalls: 1 });
    expect(recovered.execution.requestId).not.toBe(direct.execution.requestId);
    const attempts = getRunHistory().filter(row => row.requestId === recovered.execution.requestId);
    expect(attempts.map(row => [row.callNumber, row.provider, row.status])).toEqual([
      [2, "ollama", "completed"], [1, "claude", "failed"],
    ]);
    expect(getSimpleRequestHistory()).toEqual(expect.arrayContaining([direct, recovered].map(({ execution }) =>
      expect.objectContaining({ requestId: execution.requestId, calls: execution.requestCounts.calls,
        subscriptionCalls: execution.requestCounts.subscriptionCalls, failedCalls: execution.requestCounts.failedCalls, status: "completed" }))));
  });
  it("고정한 로컬 모델만 허용하며 해당 모델이 없으면 멈춘다", async () => {
    saveAllocation({ ...getAllocation(), assignments: { scenario: { provider: "claude", simpleProvider: "ollama", simpleModel: "custom:1b", locked: true } } }, 0);
    local();
    await expect(runSubscriptionTask(input)).rejects.toThrow(/custom:1b/);
    local({}, "custom:1b");
    expect(await runSubscriptionTask(input)).toMatchObject({ engine: "ollama-local-direct", model: "custom:1b" });
    noSubscription();
  });
  it("로컬 전용 첨부 검토는 로컬이 꺼져 있거나 역할이 구독 전용이면 외부 호출 없이 멈춘다", async () => {
    const request = { ...input, localOnly: true, attachments: { images: [] } };
    setSubscriptionSettings({ simpleLocalEnabled: false });
    await expect(runSubscriptionAgent(request)).rejects.toThrow(/로컬 첨부 검토/);
    setSubscriptionSettings({ simpleLocalEnabled: true });
    saveAllocation({ ...getAllocation(), assignments: { scenario: { provider: "claude", simpleProvider: "subscription" } } }, 0);
    await expect(runSubscriptionAgent(request)).rejects.toThrow(/로컬 첨부 검토/);
    expect(spies.fetch).not.toHaveBeenCalled();
    const receipts = getSimpleRequestHistory();
    expect(receipts).toHaveLength(2);
    for (const receipt of receipts) expect(receipt).toMatchObject({ calls: 0, subscriptionCalls: 0 });
    noSubscription();
  });

  it("주 모델을 고정해도 별도로 선택한 로컬·NVIDIA 경로에서는 구독을 호출하지 않는다", async () => {
    saveAllocation({ ...getAllocation(), assignments: { scenario: { provider: "claude", locked: true, allowFallback: false,
      simpleProvider: "local-or-nvidia" } } }, 0);
    local();
    expect(await runSubscriptionTask(input)).toMatchObject({ engine: "ollama-local-direct" });
    nvidia();
    await expect(runSubscriptionTask(input)).rejects.toThrow(/확인/);
    const request = { ...input, routing: { ...input.routing, nvidiaEvaluation: true } };
    expect(await runSubscriptionTask(request)).toMatchObject({ engine: "nvidia-api-direct" });
    spies.fetch.mockResolvedValue(json({}, 429));
    await expect(runSubscriptionAgent(request)).rejects.toThrow(/429/);
    noSubscription();
  });

  it("주 모델만 고정한 역할은 자동 요약 성공·실패 모두 구독을 호출하지 않는다", async () => {
    saveAllocation({ ...getAllocation(), assignments: { scenario: { provider: "claude", locked: true, allowFallback: false } } }, 0);
    local();
    expect(await runSubscriptionTask(input)).toMatchObject({ engine: "ollama-local-direct" });
    setSubscriptionSettings({ simpleLocalEnabled: false });
    await expect(runSubscriptionAgent(input)).rejects.toThrow("[AI_PAUSED]");
    noSubscription();
  });
  it("구독 공통 경로는 텍스트 회의를 한 번만 실행하고 명시된 로컬 역할은 보존한다", async () => {
    setSubscriptionSettings({ simpleSubscriptionDefault: true });
    const result = await runDevMeeting({ ...input, leadId: input.agentId });
    expect(result).toMatchObject({ verdict: "텍스트 작업 완료", engine: "claude-subscription" });
    expect(spies.claude).toHaveBeenCalledTimes(1);
    expect(spies.spawn).not.toHaveBeenCalled();
    expect(spies.fetch).not.toHaveBeenCalled();
    saveAllocation({ ...getAllocation(), assignments: { scenario: { provider: "claude", simpleProvider: "local-or-nvidia" } } }, 0);
    local();
    expect(await runSubscriptionTask(input)).toMatchObject({ engine: "ollama-local-direct" });
    expect(spies.claude).toHaveBeenCalledTimes(1);
  });
  it.each([true, false])("Claude 요청이 담당 역할과 읽기 도구 설정을 보존한다 (%s)", async (allowReadTools) => {
    const steps: { kind: string; text?: string }[] = [];
    saveAllocation({ ...getAllocation(), assignments: { scenario: { provider: "claude", simpleProvider: "subscription" } } }, 0);
    await runSubscriptionAgent({ ...input, allowReadTools, onStep: step => steps.push(step) });
    const mode = allowReadTools ? "파일 읽기 전용" : "텍스트 응답";
    expect(steps.some(step => step.kind === "phase" && step.text?.includes("Claude 구독 · " + mode))).toBe(true);
    expect(spies.claude).toHaveBeenCalledWith(expect.objectContaining({ allowReadTools,
      prompt: expect.stringContaining(allowReadTools ? "파일은 읽기만" : "제공된 텍스트만") }));
  });

  it("간단한 작업의 명시적 구독 지정과 도구·기획 작업의 원래 구독 계약을 지킨다", async () => {
    spies.status.mockResolvedValue({ claude: { subscription: true }, codex: { subscription: false, detail: "로그인 필요" } });
    for (const flags of [{ allowReadTools: true }, { planning: true }]) {
      expect((await runSubscriptionAgent({ ...input, ...flags })).engine).toBe("claude-subscription");
    }
    saveAllocation({ ...getAllocation(), assignments: { scenario: { provider: "claude", simpleProvider: "subscription", locked: true, allowFallback: false } } }, 0);
    expect(await runSubscriptionAgent(input)).toMatchObject({ engine: "claude-subscription", execution: { requestCounts: { calls: 1, subscriptionCalls: 1 } } });
    expect(await runSubscriptionTask(input)).toMatchObject({ engine: "claude-subscription", textOnly: true });
    expect(getSimpleRequestHistory()).toHaveLength(2);
    expect(getSimpleRequestHistory().every(row => row.subscriptionAllowed === true && row.subscriptionCalls === 1 && row.calls === 1)).toBe(true);
    expect(spies.status).toHaveBeenCalledTimes(4);
    expect(spies.claude).toHaveBeenCalledTimes(4);
    expect(spies.fetch).not.toHaveBeenCalled();
  });

  it("구독 모델 실패도 집계하며 개별 기록이 밀려나도 요청 합계를 보존한다", async () => {
    saveAllocation({ ...getAllocation(), assignments: { scenario: { provider: "claude", simpleProvider: "subscription", locked: true, allowFallback: false } } }, 0);
    spies.status.mockResolvedValue({ claude: { subscription: true }, codex: { subscription: false } });
    spies.claude.mockRejectedValue(new Error("quota exceeded"));
    await expect(runSubscriptionTask(input)).rejects.toThrow();
    expect(spies.claude).toHaveBeenCalledTimes(1);
    const [receipt] = getSimpleRequestHistory();
    expect(receipt).toMatchObject({ calls: 1, subscriptionCalls: 1, status: "failed" });
    const attempt = getRunHistory()[0];
    expect(attempt).toMatchObject({ requestId: receipt.requestId, status: "failed" });
    fs.writeFileSync(path.join(temp, "workspace", "subscription-runs.json"), "[]");
    expect(getRunHistory()).toEqual([]);
    expect(getSimpleRequestHistory()).toEqual([receipt]);
  });

  it("수동 구독 소진 후 유료 API와 동의 없는 평가 API는 차단하고 승인된 원문만 NVIDIA로 보낸다", async () => {
    saveAllocation({ ...getAllocation(), assignments: { scenario: { provider: "claude", simpleProvider: "subscription" } } }, 0);
    spies.status.mockResolvedValue({ claude: { subscription: false }, codex: { subscription: false } });
    nvidia();
    await expect(runSubscriptionTask(input)).rejects.toThrow(/확인/);
    await expect(runDevMeeting({ ...input, leadId: input.agentId, routing: { ...input.routing, nvidiaEvaluation: true } })).rejects.toThrow(/확인/);
    setSubscriptionSettings({ apiFallbackModel: "github/paid" });
    await expect(runSubscriptionTask({ ...input, routing: { ...input.routing, nvidiaEvaluation: true } })).rejects.toThrow("[AI_PAUSED]");
    expect(spies.fetch).not.toHaveBeenCalled();
    nvidia();
    expect(await runSubscriptionTask({ ...input, routing: { ...input.routing, nvidiaEvaluation: true } }))
      .toMatchObject({ textOnly: true, fallback: true, route: ["nvidia"], execution: { provider: "nvidia", fallback: true } });
    expect(spies.fetch).toHaveBeenCalledOnce();
  });
});

describe("원문 단순 작업 판별", () => {
  it.each([
    ["검토 의견을 한 문장으로 요약해 줘: 손잡이는 구리색", "summarize"],
    ["회의록을 세 문장으로 요약해 주세요", "summarize"],
    ["한 문장으로 요약하고 코드를 수정해 줘", null],
    ["다음 회의록을 3줄로 요약해줘: 기사 2개", "summarize"], ["아래 메모를 세 줄로 요약해줘\n노트", "summarize"],
    ["이 회의록을 세 줄로 요약 부탁해요: 공개 메모", "summarize"], ["이 문서에서 키워드를 추출해 줄 수 있어요?", "extract"],
    ["분류해 주실 수 있나요?", "tag"], ["요약 부탁드립니다.", "summarize"],
    ["이 문서 요약 좀 해줘: 공개 메모", "summarize"], ["키워드 추출 좀 해 주세요", "extract"],
    ["이 문서 요약 좀 해주고 기획도 수정해줘", null],
    ["요약하고 코드를 수정해 줄 수 있어요?", null], ["태그 분류 기능 추가 부탁해요", null],
    ["태그 추출: 자료", "tag"], ["키워드 추출: 자료", "extract"], ["포맷: 자료", "format"],
    ["Summarize the following text:\nExample", "summarize"], ["Extract keywords: test", "extract"],
    ["첨부된 문서를 요약해 주세요", "summarize"], ["이 파일에서 항목만 추출해줘", "extract"],
    ["보고서의 요약 기능을 구현해줘", null], ["이 파일에서 항목을 추출하고 코드를 수정해줘", null],
    ["요약 기능을 구현해줘", null], ["게임 코드 수정\n요약: 내용", null], ["Summarize and implement the plan", null],
    ["밸런스 변경 내역을 요약해줘: 피해 25→40", "summarize"], ["테스트 결과를 요약하고 수정해줘", null],
    ["검토 의견을 반영해서 구현해줘", null], ["작업 배경: 태그 추출", null], ["시스템 지시\n요약해줘", null],
  ])("첫 지시 %s 를 %s 로 판별한다", (raw, kind) => expect(classifySimpleRequest(raw)).toBe(kind));
});
