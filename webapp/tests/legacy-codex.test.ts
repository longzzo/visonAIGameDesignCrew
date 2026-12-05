import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ fixture: "", calls: [] as any[], ignoreKill: false, gate: null as Promise<void> | null }));
vi.mock("node:child_process", async original => {
  const actual = await original<typeof import("node:child_process")>();
  return { ...actual, spawn: (exe: string, args: string[], options: any) => {
    const child = actual.spawn(process.execPath, [state.fixture], options);
    state.calls.push({ exe, args, options, child });
    if (state.ignoreKill) child.kill = vi.fn(() => true);
    return child;
  } };
});
vi.mock("../server/subscription-agents.mjs", async original => {
  const actual = await original<typeof import("../server/subscription-agents.mjs")>();
  return { ...actual, findCodexExecutable: () => "fixture-codex", getSubscriptionStatus: async () => ({ codex: { subscription: true } }),
    withSubscriptionSlot: async (fn: () => Promise<unknown>) => { if (state.gate) await state.gate; return fn(); } };
});
import { runCodexTask } from "../server/dev-provider.mjs";
import { legacyCodexArguments } from "../server/legacy-codex.mjs";
import { acquireWorkspaceLease, inspectWorkspaceLease, recoverWorkspaceLease } from "../server/workspace-lease.mjs";
let temp: string;
const success = `${JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "검증용 응답" } })}\n${JSON.stringify({ type: "turn.completed", usage: { input_tokens: 3, output_tokens: 4 } })}\n`;
const fixture = (events = success, delay = 0) => fs.writeFileSync(state.fixture, `process.stdin.resume(); process.stdin.on('end',()=>{process.stdout.write(${JSON.stringify(events)}); setTimeout(()=>process.exit(0),${delay});});`);
const run = (extra = {}) => runCodexTask({ agentId: "ugp", task: "테스트 전용", model: "", ...extra });
beforeEach(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-legacy-codex-")); state.fixture = path.join(temp, "fixture.cjs"); state.calls = []; state.ignoreKill = false; state.gate = null;
  vi.stubEnv("VE_CODEX_WORKDIR", temp); vi.stubEnv("VE_DATA_ROOT", temp); vi.stubEnv("OPENAI_API_KEY", "test-only"); vi.stubEnv("CODEX_API_KEY", "test-only");
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });

it("완료 이벤트 후에도 실제 close까지 쓰기 잠금·자식 PID를 유지한다", async () => {
  fixture(success, 250); let completed: (() => void) | undefined;
  const seen = new Promise<void>(resolve => { completed = resolve; });
  const pending = run({ onStep: (step: any) => { if (step.kind === "say") completed!(); } });
  await seen; expect(inspectWorkspaceLease(temp)).toMatchObject({ alive: true, childPid: state.calls[0].child.pid });
  expect(() => acquireWorkspaceLease(temp, { type: "goal" })).toThrow(/잠금/);
  expect((await pending).ok).toBe(true); expect(inspectWorkspaceLease(temp)).toBeNull();
  const call = state.calls[0]; expect(call.args).toContain("workspace-write"); expect(call.args).toContain("--ignore-user-config"); expect(call.args).toContain("mcp_servers={}");
  expect(call.options.cwd).toBe(fs.realpathSync.native(temp)); expect(call.options.windowsHide).toBe(true);
  expect(call.options.env.OPENAI_API_KEY).toBeUndefined(); expect(call.options.env.CODEX_API_KEY).toBeUndefined();
});
it.each(["abort", "malformed", "failed"])("%s 발생 후 종료 요청만으로 잠금을 해제하지 않는다", async kind => {
  state.ignoreKill = true; fixture(kind === "malformed" ? "not json\n" : kind === "failed" ? '{"type":"turn.failed"}\n' : success, 400);
  const controller = new AbortController(); const pending = run({ signal: controller.signal }).then(() => "unexpected", error => error.message);
  await vi.waitFor(() => expect(inspectWorkspaceLease(temp)?.childPid).toBeGreaterThan(0));
  if (kind === "abort") controller.abort();
  await vi.waitFor(() => expect(state.calls[0].child.kill).toHaveBeenCalled());
  expect(inspectWorkspaceLease(temp)?.alive).toBe(true); expect(() => acquireWorkspaceLease(temp, { type: "asset" })).toThrow(/잠금/);
  expect(await pending).not.toBe("unexpected"); expect(inspectWorkspaceLease(temp)).toBeNull();
});
it("슬롯 대기 중 작업 폴더가 바뀌면 어느 폴더에서도 실행하지 않는다", async () => {
  fixture(); let release: () => void = () => {}; state.gate = new Promise<void>(resolve => { release = resolve; });
  const pending = run().then(() => "unexpected", error => error.message);
  await vi.waitFor(() => expect(inspectWorkspaceLease(temp)).not.toBeNull());
  const other = path.join(temp, "other"); fs.mkdirSync(other); vi.stubEnv("VE_CODEX_WORKDIR", other); release();
  expect(await pending).toMatch(/폴더가 변경/); expect(state.calls).toHaveLength(0); expect(inspectWorkspaceLease(temp)).toBeNull();
});
it("기존 목표의 잠금이 있으면 구독 CLI를 시작하지 않는다", async () => {
  fixture(); const lease = acquireWorkspaceLease(temp, { type: "goal" });
  try { await expect(run()).rejects.toThrow(/잠금/); expect(state.calls).toHaveLength(0); } finally { lease.release(); }
});
it("읽기 전용 실행은 쓰기 권한을 주지 않으며 완료 없는 응답을 거부한다", async () => {
  fixture('{"type":"item.completed","item":{"type":"agent_message","text":"중간 응답"}}\n');
  await expect(run({ readOnly: true })).rejects.toThrow(/완료/); expect(inspectWorkspaceLease(temp)).toBeNull();
  expect(state.calls[0].args).toContain("read-only"); expect(state.calls[0].args).not.toContain("workspace-write");
});
it("부모가 종료됐어도 살아 있는 자식의 잠금을 복구하지 않는다", async () => {
  const { spawn, spawnSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  const tracked = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true });
  const exited = new Promise(resolve => tracked.once("exit", resolve));
  const moduleUrl = pathToFileURL(path.resolve("server/workspace-lease.mjs")).href;
  let token: string | undefined;
  try {
    const parent = spawnSync(process.execPath, ["--input-type=module", "-e", `import { acquireWorkspaceLease } from ${JSON.stringify(moduleUrl)};
      acquireWorkspaceLease(process.argv[1], {}).trackChild(Number(process.argv[2]));`, temp, String(tracked.pid)], { windowsHide: true });
    expect(parent.status, parent.stderr.toString()).toBe(0);
    const lease = inspectWorkspaceLease(temp)!;
    token = lease.token;
    expect(lease).toMatchObject({ ownerAlive: false, childAlive: true, alive: true });
    expect(() => recoverWorkspaceLease(temp, lease.token)).toThrow(/자식/);
  } finally {
    tracked.kill();
    await exited;
    if (token) recoverWorkspaceLease(temp, token);
  }
});
it("모델·추론 값으로 CLI 설정을 주입하거나 권한 우회하지 않는다", () => {
  expect(() => legacyCodexArguments({ workdir: temp, model: "x\n--bad", effort: "", readOnly: false })).toThrow();
  expect(() => legacyCodexArguments({ workdir: temp, model: "", effort: 'high"\nother=true', readOnly: false })).toThrow();
  expect(legacyCodexArguments({ workdir: temp, model: "", effort: "high", readOnly: false })).not.toContain("--dangerously-bypass-approvals-and-sandbox");
});
