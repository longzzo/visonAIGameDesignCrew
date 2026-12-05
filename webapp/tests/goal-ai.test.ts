import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ fixture: "", calls: [] as any[] }));
vi.mock("node:child_process", async original => {
  const actual = await original<typeof import("node:child_process")>();
  return { ...actual, spawn: (exe: string, args: string[], options: any) => {
    state.calls.push({ exe, args, options });
    return actual.spawn(process.execPath, [state.fixture], options);
  } };
});
vi.mock("../server/subscription-agents.mjs", async original => {
  const actual = await original<typeof import("../server/subscription-agents.mjs")>();
  return { ...actual, findClaudeExecutable: () => "fixture-claude", findCodexExecutable: () => "fixture-codex" };
});
import { getRunHistory } from "../server/subscription-allocation.mjs";
import { runGoalAi, runSubscriptionJson, goalPrompt, missingGoalCliOptions } from "../server/goal-ai.mjs";

it("Claude 구현에 필요한 옵션을 이름 전체로 대조한다", () => {
  const help = "--output-format --safe-mode --permission-mode --tools-extra --strict-mcp-config --mcp-config --no-session-persistence --json-schema --model";
  expect(missingGoalCliOptions("claude", help)).toEqual(["--tools"]);
  expect(missingGoalCliOptions("claude", help + " --tools")).toEqual([]);
});

describe("공식 CLI 구독 목표 프로토콜 (가짜 CLI 프로세스)", () => {
  let temp: string;
  const goal = (provider = "codex") => ({ project: "test", id: "goal-role-test", plan: { objective: "수정", acceptanceCriteria: ["조건"], scope: ["src"], testPlan: ["테스트"], workdir: temp,
    roles: { planner: provider, implementer: provider, reviewer: provider } }, execution: { runtime: { models: { codex: "chosen-model", claude: "chosen-claude" } } }, attempts: [] });
  const fixture = (output: string) => fs.writeFileSync(state.fixture, `process.stdin.resume(); process.stdin.on('end',()=>{process.stdout.write(${JSON.stringify(output)});});`);
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-goal-cli-test-"));
    fs.mkdirSync(path.join(temp, "workspace/projects/test"), { recursive: true });
    fs.mkdirSync(path.join(temp, "src")); fs.writeFileSync(path.join(temp, "src/player.cs"), "original code");
    state.fixture = path.join(temp, "fixture.cjs"); state.calls = [];
    vi.stubEnv("VE_DATA_ROOT", temp); vi.stubEnv("OPENAI_API_KEY", "test-only"); vi.stubEnv("CODEX_API_KEY", "test-only");
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });
  it("Codex 구독 CLI에 읽기 전용·사용자 설정 분리·도구 제한·선택 모델을 전달한다", async () => {
    fixture(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '{"changes":[]}' } }) + "\n" + JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1 } }));
    expect(await runGoalAi("implement", { goal: goal(), signal: new AbortController().signal })).toEqual({ changes: [] });
    const call = state.calls[0];
    expect(call.args).toContain("--ignore-user-config"); expect(call.args).toContain("read-only"); expect(call.args).toContain("chosen-model");
    expect(call.args).toContain("shell_tool"); expect(call.args).toContain("plugins");
    expect(call.options.env.OPENAI_API_KEY).toBeUndefined(); expect(call.options.env.CODEX_API_KEY).toBeUndefined();
    expect(call.options.cwd).not.toBe(temp); expect(fs.existsSync(call.options.cwd)).toBe(false);
    expect(fs.readFileSync(path.join(temp, "src/player.cs"), "utf8")).toBe("original code");
  });
  it("Claude 구현 변경안은 무도구·계획 권한에서 구조 출력으로 받고 직접 파일을 쓰지 않는다", async () => {
    fixture(JSON.stringify({ subtype: "success", is_error: false, structured_output: { changes: [] }, usage: {} }));
    expect(await runGoalAi("implement", { goal: goal("claude"), signal: new AbortController().signal })).toEqual({ changes: [] });
    expect(state.calls[0].args).toContain("--safe-mode"); expect(state.calls[0].args).toContain("--strict-mcp-config");
    expect(state.calls[0].args[state.calls[0].args.indexOf("--tools") + 1]).toBe("");
    expect(state.calls[0].args).not.toContain("--dangerously-skip-permissions");
  });
  it("Codex 기획·Claude 변경안·Codex 검토의 실제 호출과 보고된 사용 모델을 구별한다", async () => {
    const mixed = goal();
    mixed.plan.roles.implementer = "claude";
    const codexReply = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '{}' } }) + "\n" + JSON.stringify({ type: "turn.completed" });
    fixture(codexReply);
    await runGoalAi("plan", { goal: mixed });
    fixture(JSON.stringify({ subtype: "success", structured_output: { changes: [] }, modelUsage: { "reported-model": { outputTokens: 4 } } }));
    await runGoalAi("implement", { goal: mixed });
    fixture(codexReply);
    await runGoalAi("review", { goal: mixed });
    expect(state.calls.map(call => call.exe)).toEqual(["fixture-codex", "fixture-claude", "fixture-codex"]);
    const history = getRunHistory().reverse();
    expect(history.map(row => row.goalRef)).toEqual(Array(3).fill({ project: mixed.project, id: mixed.id }));
    expect(history.map(row => [row.provider, row.actualModel])).toEqual([["codex", null], ["claude", "reported-model"], ["codex", null]]);
    expect(history[1]).toMatchObject({ requestedModel: "chosen-claude", reason: "Goal implement · 승인 범위의 파일 변경안 작성" });
    fixture(JSON.stringify({ subtype: "success", structured_output: { changes: [] }, modelUsage: {
      first: { inputTokens: 3 }, second: { outputTokens: 2 },
    } }));
    await runGoalAi("implement", { goal: mixed });
    expect(getRunHistory()[0].actualModel).toBeNull();
  });
  it("최종 응답만 있고 완료 이벤트가 없는 CLI 결과를 거부한다", async () => {
    fixture(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '{"changes":[]}' } }));
    await expect(runGoalAi("implement", { goal: goal(), signal: new AbortController().signal })).rejects.toThrow(/완료 이벤트/);
  });
  it("PID 기록에 실패하면 원문을 stdin으로 보내기 전에 CLI를 종료한다", async () => {
    const received = path.join(temp, "received.txt");
    fs.writeFileSync(state.fixture, `process.stdin.on('data', data => require('node:fs').writeFileSync(${JSON.stringify(received)}, data));`);
    await expect(runSubscriptionJson({ provider: "codex", prompt: "private selected source", schema: { type: "object" }, onSpawn: () => { throw new Error("PID 저장 실패"); } })).rejects.toThrow(/중단/);
    expect(fs.existsSync(received)).toBe(false);
  });
  it("컨텍스트에 실제 파일 해시·내용을 포함하고 과대 입력을 조용히 자르지 않는다", () => {
    expect(goalPrompt("implement", goal())).toContain("original code");
    fs.writeFileSync(path.join(temp, "src/player.cs"), "x".repeat(100_000));
    expect(() => goalPrompt("implement", goal())).toThrow(/핵심 조건/);
  });
});
