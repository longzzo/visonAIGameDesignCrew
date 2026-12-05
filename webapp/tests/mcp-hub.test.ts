import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireWorkspaceLease, inspectWorkspaceLease } from "../server/workspace-lease.mjs";

const mocks = vi.hoisted(() => ({ clients: [] as any[], transports: [] as any[], failList: false, extraTools: [] as any[] }));
vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({ Client: class {
  connect = vi.fn(async () => {});
  listTools = vi.fn(async () => { if (mocks.failList) throw new Error("목록 실패"); return { tools: [{ name: "read", description: "조회" }, { name: "write" }, ...mocks.extraTools] }; });
  close = vi.fn(async () => {});
  callTool = vi.fn(async () => ({ content: [{ type: "text", text: "ok" }] }));
  listResources = vi.fn(async () => ({ resources: [] }));
  readResource = vi.fn();
  constructor() { mocks.clients.push(this); }
} }));
vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => ({ StdioClientTransport: class {
  close = vi.fn(async () => {});
  constructor(public options: any) { mocks.transports.push(this); }
} }));

describe("MCP 격리 설정·연결 수명 (프로세스 모의)", () => {
  let temp: string, config: string, hub: typeof import("../server/mcp-hub.mjs");
  const definition = { id: "unity-coplay", command: "test-only", args: [] as string[], enabled: true, toolsAllow: ["read"] };
  const save = (servers: any[]) => fs.writeFileSync(config, JSON.stringify({ servers, assignments: { _default: [] } }));
  beforeEach(async () => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-mcp-config-")); config = path.join(temp, "mcp.json");
    definition.args = ["@modelcontextprotocol/server-filesystem", temp];
    save([definition]); vi.stubEnv("VE_MCP_CONFIG", config); vi.stubEnv("VE_DATA_ROOT", temp); vi.stubEnv("VE_UNITY_DIR", "");
    mocks.clients = []; mocks.transports = []; mocks.failList = false; mocks.extraTools = []; vi.resetModules();
    hub = await import("../server/mcp-hub.mjs");
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); fs.rmSync(temp, { recursive: true, force: true }); });
  it("전용 설정의 서버만 연결하며 재연결 동시 요청을 합친다", async () => {
    await Promise.all([hub.startHub(), hub.startHub()]);
    expect(mocks.clients).toHaveLength(1); expect(mocks.transports[0].options.command).toBe("test-only");
    expect(hub.allTools().map(tool => tool.name)).toEqual(["read"]);
    await expect(hub.callTool("unity-coplay", "write", {})).rejects.toThrow(/차단/);
  });
  it("허용과 차단이 겹치거나 잘못된 목록이면 직접 호출도 차단한다", async () => {
    for (const toolsDeny of [["read"], "read", [null]]) {
      save([{ ...definition, toolsDeny }]);
      await hub.startHub();
      expect(hub.allTools()).toEqual([]);
      await expect(hub.callTool("unity-coplay","read",{})).rejects.toThrow(/차단/);
    }
  });
  it("비활성·삭제 직후 도구 실행을 막고 재연결에서 기존 프로세스를 닫는다", async () => {
    await hub.startHub(); save([{ ...definition, enabled: false }]);
    expect(hub.allTools()).toEqual([]);
    expect((hub.statusList()[0] as any).status).toBe("disabled");
    await expect(hub.callTool("unity-coplay", "read", {})).rejects.toThrow(/비활성/);
    await hub.startHub(); expect(mocks.clients[0].close).toHaveBeenCalled();
    save([definition]); await hub.startHub(); save([]); hub.statusList();
    await hub.startHub(); expect(mocks.clients[1].close).toHaveBeenCalled();
  });
  it("연결 실패 뒤 자식 프로세스와 전송 핸들을 정리한다", async () => {
    mocks.failList = true; await hub.startHub();
    expect((hub.statusList()[0] as any).status).toBe("error");
    expect(mocks.clients[0].close).toHaveBeenCalled(); expect(mocks.transports[0].close).toHaveBeenCalled();
    expect(hub.allTools()).toEqual([]);
  });
  it("목표가 연결을 점유한 동안 재연결·일반 호출을 막고 설정 변경도 감지한다", async () => {
    await hub.startHub(); const session = hub.acquireServerSession("unity-coplay", "test");
    await expect(hub.startHub()).rejects.toThrow(/재시작/);
    await expect(hub.callTool("unity-coplay", "read", {})).rejects.toThrow(/사용 중/);
    expect(() => hub.setUnityDir(temp)).toThrow(/연결 경로/);
    save([{ ...definition, args: ["new-target"] }]);
    await expect(session.resources()).rejects.toThrow(/연결이 변경/);
    session.release(); await hub.startHub(); expect(mocks.clients).toHaveLength(2);
  });
  it("명시한 테스트 설정이 없을 때 기존 저장소 서버로 폴백하지 않는다", async () => {
    fs.unlinkSync(config); await hub.startHub(); expect(mocks.clients).toEqual([]); expect(hub.statusList()).toEqual([]);
  });
  it("일반 도구가 실행 중이면 목표 점유·재연결·대상 변경을 막는다", async () => {
    await hub.startHub(); let finish: (value: unknown) => void = () => {};
    mocks.clients[0].callTool.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = hub.callTool("unity-coplay", "read", {});
    await vi.waitFor(() => expect(mocks.clients[0].callTool).toHaveBeenCalled());
    expect(() => hub.acquireServerSession("unity-coplay", "goal")).toThrow(/사용 중|실행 중/);
    const { listMcpRecovery, recoverMcpExecution } = await import("../server/mcp-execution.mjs");
    const running = listMcpRecovery()[0]; expect(running.canRecover).toBe(false);
    expect(() => recoverMcpExecution({ ...running, externalStopped: true })).toThrow(/실행 중/);
    await expect(hub.reconnect()).rejects.toThrow(/재시작/); expect(() => hub.setUnityDir(temp)).toThrow(/연결 경로/);
    finish({ content: [] }); await pending;
    const session = hub.acquireServerSession("unity-coplay", "goal"); session.release();
  });
  it("Codex 폴더와 다른 실제 MCP 폴더를 잠그고 모델 왕복 사이에도 유지한다", async () => {
    const target = path.join(temp, "target"), unrelated = path.join(temp, "codex");
    fs.mkdirSync(target); fs.mkdirSync(unrelated); vi.stubEnv("VE_CODEX_WORKDIR", unrelated);
    save([{ ...definition, args: ["@modelcontextprotocol/server-filesystem", target] }]);
    await hub.startHub();
    const { acquireMcpExecution } = await import("../server/mcp-execution.mjs");
    const execution = await acquireMcpExecution([definition.id], { type: "legacy-mcp" });
    try {
      expect(execution.roots).toEqual([fs.realpathSync.native(target)]);
      const unrelatedLease = acquireWorkspaceLease(unrelated, {}); unrelatedLease.release();
      await execution.call(definition.id, "read", {});
      expect(() => acquireWorkspaceLease(target, { type: "goal" })).toThrow(/잠금/);
      expect(() => acquireWorkspaceLease(temp, { type: "goal" })).toThrow(/잠금/);
      expect(inspectWorkspaceLease(target)?.externalPending).toBeNull();
    } finally { execution.release(); }
    expect(inspectWorkspaceLease(target)).toBeNull();
  });
  it("여러 연결의 부모·자식 대상을 하나로 묶고 일부 잠금 실패 시 모두 해제한다", async () => {
    const child = path.join(temp, "child"); fs.mkdirSync(child);
    save([definition, { ...definition, id: "second", args: ["@modelcontextprotocol/server-filesystem", child] }]);
    await hub.startHub(); const { acquireMcpExecution } = await import("../server/mcp-execution.mjs");
    const session = await acquireMcpExecution([definition.id, "second"], {});
    expect(session.roots).toEqual([fs.realpathSync.native(temp)]); session.release();
    const existing = acquireWorkspaceLease(child, {});
    try { await expect(acquireMcpExecution([definition.id, "second"], {})).rejects.toThrow(/잠금/); }
    finally { existing.release(); }
    expect(inspectWorkspaceLease(temp)).toBeNull();
    const next = await acquireMcpExecution([definition.id], {}); next.release();
  });
  it("시간 초과 시 종료 불명 기록과 잠금을 보존하고 추가 도구 실행을 거부한다", async () => {
    await hub.startHub(); const { acquireMcpExecution } = await import("../server/mcp-execution.mjs");
    const session = await acquireMcpExecution([definition.id], { type: "legacy-mcp" });
    mocks.clients[0].callTool.mockImplementationOnce(async () => {
      expect(inspectWorkspaceLease(temp)?.externalPending).toMatchObject({ server: definition.id, tool: "read" });
      throw new Error("request timeout");
    });
    try {
      await expect(session.call(definition.id, "read", {})).rejects.toMatchObject({ fatalMcp: true });
      session.release();
      expect(inspectWorkspaceLease(temp)?.externalPending).toMatchObject({ server: definition.id, tool: "read" });
      expect(() => acquireWorkspaceLease(temp, {})).toThrow(/잠금/);
      await expect(session.call(definition.id, "read", {})).rejects.toThrow(/종료/);
      expect(mocks.clients[0].callTool).toHaveBeenCalledTimes(1);
      const { listMcpRecovery, recoverMcpExecution } = await import("../server/mcp-execution.mjs");
      const record = listMcpRecovery()[0]; expect(record).toMatchObject({ workdir: fs.realpathSync.native(temp), canRecover: true });
      expect(() => recoverMcpExecution({ ...record, externalStopped: false })).toThrow(/직접 확인/);
      expect(() => recoverMcpExecution({ ...record, token: "stale", externalStopped: true })).toThrow(/변경/);
      recoverMcpExecution({ ...record, externalStopped: true });
      expect(listMcpRecovery()).toEqual([]); expect(inspectWorkspaceLease(temp)).toBeNull();
      const next = await acquireMcpExecution([definition.id], { type: "legacy-mcp" }); next.release();
    } finally {
      // 모의 도구가 이미 reject로 종료된 이 테스트 소유 잠금만 정리한다.
      const lock = inspectWorkspaceLease(temp);
      const { digest } = await import("../server/goal-workspace.mjs");
      const root = fs.realpathSync.native(temp), identity = process.platform === "win32" ? root.toLowerCase() : root;
      const filename = path.join(os.tmpdir(), "vision-engine-workspace-leases", `${digest(identity)}.json`);
      if (lock) { expect(JSON.parse(fs.readFileSync(filename, "utf8")).token).toBe(lock.token); fs.unlinkSync(filename); }
    }
  });
  it("고정 Git 경로를 잠그고 도구 인자의 다른 저장소 경로를 덮어쓴다", async () => {
    save([{ ...definition, id: "git", args: ["mcp-server-git", "--repository", temp], argsFix: { repo_path: temp } }]);
    await hub.startHub(); await hub.callTool("git", "read", { repo_path: "unrelated" });
    expect(mocks.clients[0].callTool).toHaveBeenCalledWith({ name: "read", arguments: { repo_path: temp } }, undefined, expect.anything());
    expect(inspectWorkspaceLease(temp)).toBeNull();
  });
  it("대상 불명 서버와 배정 정보가 없는 에이전트를 허용하지 않는다", async () => {
    save([{ ...definition, id: "custom", args: ["unknown-server"] }]); await hub.startHub();
    expect(hub.toolsForAgent("unknown")).toEqual([]);
    await expect(hub.callTool("custom", "read", {})).rejects.toThrow(/대상 폴더/);
    expect(mocks.clients[0].callTool).not.toHaveBeenCalled();
    fs.writeFileSync(config, JSON.stringify({ servers: [{ ...definition, id: "custom", args: ["unknown-server"] }] }));
    expect(hub.toolsForAgent("unknown")).toEqual([]);
  });
  it("실제 개발 루프가 MCP 대상 잠금을 두 번의 모델 요청 사이에도 유지한다", async () => {
    const target = path.join(temp, "project"); fs.mkdirSync(target);
    fs.writeFileSync(config, JSON.stringify({ servers: [{ ...definition, args: ["@modelcontextprotocol/server-filesystem", target] }], assignments: { ugp: [definition.id], _default: [] } }));
    const providerConfig = path.join(temp, "provider.json");
    fs.writeFileSync(providerConfig, JSON.stringify({ models: { providers: { mock: { baseUrl: "https://model.test", apiKey: "test-only" } } } }));
    vi.stubEnv("OPENCLAW_CONFIG_PATH", providerConfig);
    let round = 0;
    const fetchMock = vi.fn(async () => {
      expect(() => acquireWorkspaceLease(target, { type: "goal" })).toThrow(/잠금/);
      const message = round++ === 0 ? { content: "조회", tool_calls: [{ id: "one", function: { name: `${definition.id}__read`, arguments: "{}" } }] } : { content: "조회 완료" };
      return { ok: true, json: async () => ({ choices: [{ message, finish_reason: round === 1 ? "tool_calls" : "stop" }] }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    const { runDevTask } = await import("../server/dev-provider.mjs");
    const result = await runDevTask({ agentId: "ugp", task: "테스트 조회", model: "mock/test" });
    expect(result.ok).toBe(true); expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mocks.clients[0].callTool).toHaveBeenCalledTimes(1); expect(inspectWorkspaceLease(target)).toBeNull();
  });
  it("Coplay의 실제 프로젝트를 읽고 실행 전 대상 변경과 별도 비동기 작업을 차단한다", async () => {
    const actual = path.join(temp, "actual"), other = path.join(temp, "other"); fs.mkdirSync(actual); fs.mkdirSync(other);
    mocks.extraTools = [{ name: "run_tests" }, { name: "set_active_instance" }];
    save([{ ...definition, args: ["mcp-for-unity"], toolsAllow: ["read", "run_tests", "set_active_instance"] }]);
    await hub.startHub();
    const client = mocks.clients[0];
    client.listResources.mockResolvedValue({ resources: [{ name: "project_info", uri: "unity://project/info" }] });
    let root = actual;
    client.readResource.mockImplementation(async () => ({ contents: [{ uri: "unity://project/info", mimeType: "application/json", text: JSON.stringify({ success: true, data: { projectRoot: root } }) }] }));
    const { acquireMcpExecution } = await import("../server/mcp-execution.mjs");
    const execution = await acquireMcpExecution([definition.id], {});
    try {
      expect(execution.roots).toEqual([fs.realpathSync.native(actual)]);
      await expect(execution.read(definition.id, "project_info")).resolves.toHaveProperty("contents");
      await expect(execution.read(definition.id, "missing")).rejects.toThrow(/리소스/);
      await execution.call(definition.id, "read", {});
      await expect(execution.call(definition.id, "run_tests", {})).rejects.toThrow(/목표 실행/);
      await expect(execution.call(definition.id, "set_active_instance", {})).rejects.toThrow(/목표 실행/);
      root = other;
      await expect(execution.call(definition.id, "read", {})).rejects.toMatchObject({ fatalMcp: true });
      expect(client.callTool).toHaveBeenCalledTimes(1);
    } finally { execution.release(); }
    expect(inspectWorkspaceLease(actual)).toBeNull();
  });
});
