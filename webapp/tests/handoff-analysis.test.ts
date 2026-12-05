import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../server/subscription-policy.mjs", () => ({ getSubscriptionSettings: () => ({ codexModel: "fixture-model" }) }));
vi.mock("../server/goal-ai.mjs", () => ({ goalAiPreflight: vi.fn(), runSubscriptionJson: vi.fn() }));
import { saveHandoff, readHandoff, updateHandoff, reviewHandoff, approveHandoff, applyHandoffAnalysis, updateHandoffAnalysis, rebindRestoredHandoff } from "../server/handoff-store.mjs";
import { analyzeHandoff, previewHandoffAnalysis, cancelHandoffAnalysis, recoverHandoffAnalysis } from "../server/handoff-analysis.mjs";

describe("선택 원문 구독 분석 (모의 AI)", () => {
  let temp: string;
  const project = "test";
  const create = (text = "목표: 체력 수정\n테스트: 통과 주장\napi_key=private-example-value") => saveHandoff(project, { title: "분석 검증", format: "text", text }, { storeOriginal: true, acknowledgeWarnings: true }).record;
  const request = (record: any, ranges = [{ messageId: "message-1", startLine: 1, endLine: 2 }]) => {
    const input = { provider: "codex", ranges };
    return { ...input, previewHash: previewHandoffAnalysis(project, record.id, record.revision, input).previewHash, allowSubscription: true, allowTransmission: true, acknowledgeWarnings: true };
  };
  const value = () => ({ items: [{ kind: "test_claim", key: "", text: "통과했다고 주장함", messageId: "message-1", line: 2, quote: "통과 주장" }], limitations: "테스트 실행 증거 없음" });
  const adapters = (result: any = value()) => ({ preflight: vi.fn(async () => ({ models: { codex: "fixture-model" } })), run: vi.fn(async (_input: any) => result) });
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-handoff-analysis-")); vi.stubEnv("VE_DATA_ROOT", temp);
    fs.mkdirSync(path.join(temp, "workspace/projects/test"), { recursive: true });
    fs.writeFileSync(path.join(temp, "workspace/projects/test/project.json"), JSON.stringify({ id: project, name: "모의 검증" }));
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });

  it("미리보기는 선택 줄만 포함하고 저장·AI 호출 없이 토큰 예산을 계산한다", () => {
    const record = create(), input = request(record);
    const preview = previewHandoffAnalysis(project, record.id, record.revision, input);
    expect(JSON.stringify(preview)).not.toContain("private-example-value");
    expect(preview.warnings).toEqual([]); expect(preview.estimatedTokens).toBeGreaterThan(0);
    expect(readHandoff(project, record.id)).toEqual(record);
    expect(() => request(record, [input.ranges[0], input.ranges[0]])).toThrow(/중복/);
    expect(() => request(record, [{ messageId: "message-2", startLine: 1, endLine: 1 }])).toThrow(/원문/);
  });
  it("전송·구독 동의 및 현재 미리보기 해시가 없으면 호출하지 않는다", async () => {
    const record = create(), input = request(record), mock = adapters();
    for (const patch of [{ allowSubscription: false }, { allowTransmission: false }, { previewHash: "stale" }]) {
      await expect(analyzeHandoff(project, record.id, record.revision, { ...input, ...patch }, mock)).rejects.toThrow();
    }
    const secret = request(record, [{ messageId: "message-1", startLine: 3, endLine: 3 }]);
    await expect(analyzeHandoff(project, record.id, record.revision, { ...secret, acknowledgeWarnings: false }, mock)).rejects.toThrow(/경고/);
    expect(mock.preflight).not.toHaveBeenCalled(); expect(mock.run).not.toHaveBeenCalled();
  });
  it("원문·기존 초안을 보존하고 인용 검토·명시적 반영 후에도 미검증 상태를 유지한다", async () => {
    const record = create(), mock = adapters();
    mock.run.mockImplementationOnce(async input => { input.onSpawn(99999999); return value(); });
    const ready = await analyzeHandoff(project, record.id, record.revision, request(record), mock);
    expect(ready.items).toEqual(record.items); expect(ready.source).toEqual(record.source);
    expect(ready.analysis).toMatchObject({ status: "ready", childPid: 99999999 });
    expect(mock.run.mock.calls[0][0].prompt).not.toContain("private-example-value");
    expect(() => applyHandoffAnalysis(project, ready.id, ready.revision, ready.analysis.jobId, false)).toThrow();
    const applied = applyHandoffAnalysis(project, ready.id, ready.revision, ready.analysis.jobId, true);
    expect(applied.items).toHaveLength(1); expect(applied.items[0]).toMatchObject({ kind: "test_claim", evidence: "unverified", source: { messageId: "message-1", line: 2 } });
    expect(applied.status).toBe("draft"); expect(applied.source).toEqual(record.source);
  });
  it.each([
    { quote: "원문에 없는 인용" }, { line: 3, quote: "private-example-value" }, { kind: "verified" }, { text: "" },
  ])("잘못된 분석 항목 %j를 거부하고 초안을 보존한다", async patch => {
    const record = create(), result = value(); Object.assign(result.items[0], patch);
    const failed = await analyzeHandoff(project, record.id, record.revision, request(record), adapters(result));
    expect(failed.analysis.status).toBe("failed"); expect(failed.items).toEqual(record.items); expect(failed.analysis.items).toBeUndefined();
  });
  it("같은 성공 요청은 재호출하지 않고 재분석 선택 때만 호출한다", async () => {
    const record = create(), mock = adapters();
    const ready = await analyzeHandoff(project, record.id, record.revision, request(record), mock);
    const duplicate = await analyzeHandoff(project, ready.id, ready.revision, request(ready), mock);
    expect(duplicate).toEqual(ready); expect(mock.run).toHaveBeenCalledTimes(1);
    await analyzeHandoff(project, ready.id, ready.revision, { ...request(ready), rerun: true }, mock);
    expect(mock.run).toHaveBeenCalledTimes(2);
  });
  it("분석 중 편집·승인·중복 실행을 차단하고 CLI 종료 전에는 중단 완료로 처리하지 않는다", async () => {
    const record = create(), mock = adapters();
    let finish: () => void = () => {};
    mock.run.mockImplementationOnce(input => new Promise(resolve => { finish = () => resolve(value()); expect(input.signal.aborted).toBe(false); }));
    const running = analyzeHandoff(project, record.id, record.revision, request(record), mock);
    await vi.waitFor(() => expect(mock.run).toHaveBeenCalledOnce());
    const current = readHandoff(project, record.id);
    expect(() => updateHandoff(project, record.id, current.revision, record.items)).toThrow(/진행/);
    expect(() => approveHandoff(project, record.id, current.revision, { canonHash: reviewHandoff(project, record.id).canonHash, reviewedCanon: true, itemIds: [record.items[0].id] })).toThrow(/분석/);
    await expect(analyzeHandoff(project, record.id, current.revision, request(current), mock)).rejects.toThrow(/진행/);
    cancelHandoffAnalysis(project, record.id);
    expect(readHandoff(project, record.id).analysis.status).toBe("running");
    finish(); const canceled = await running;
    expect(canceled.analysis.status).toBe("canceled"); expect(canceled.items).toEqual(record.items);
  });
  it("선택 모델 변경은 전송 전에 중단한다", async () => {
    const record = create(), mock = adapters(); mock.preflight.mockResolvedValue({ models: { codex: "changed" } });
    const failed = await analyzeHandoff(project, record.id, record.revision, request(record), mock);
    expect(failed.analysis.error).toMatch(/모델 설정/); expect(mock.run).not.toHaveBeenCalled();
  });
  it("승인된 기록은 재분석하지 않는다", async () => {
    const record = create(), input = request(record);
    const approved = approveHandoff(project, record.id, record.revision, { canonHash: reviewHandoff(project, record.id).canonHash, reviewedCanon: true, itemIds: [record.items[0].id] });
    await expect(analyzeHandoff(project, record.id, approved.revision, input, adapters())).rejects.toThrow(/초안/);
  });
  it("소유 서버·CLI가 살아 있거나 확인하지 않으면 복구하지 않고 종료 확인 후에도 재실행하지 않는다", () => {
    const record = create();
    let current = updateHandoffAnalysis(project, record.id, record.revision, () => ({ jobId: "fixture", status: "running", pid: process.pid }));
    expect(() => recoverHandoffAnalysis(project, record.id, current.revision, true)).toThrow(/종료/);
    current = updateHandoffAnalysis(project, record.id, current.revision, analysis => ({ ...analysis, pid: 99999999, childPid: process.pid }));
    expect(() => recoverHandoffAnalysis(project, record.id, current.revision, true)).toThrow(/종료/);
    current = updateHandoffAnalysis(project, record.id, current.revision, analysis => ({ ...analysis, childPid: 99999999 }));
    expect(() => recoverHandoffAnalysis(project, record.id, current.revision, false)).toThrow(/확인/);
    expect(recoverHandoffAnalysis(project, record.id, current.revision, true).analysis.status).toBe("interrupted");
  });
  it("예산 초과는 원문을 조용히 자르지 않고 거부한다", () => {
    const record = create("목표: " + "가".repeat(7000));
    expect(() => request(record, [{ messageId: "message-1", startLine: 1, endLine: 1 }])).toThrow(/자르지/);
    expect(readHandoff(project, record.id).analysis).toBeUndefined();
  });
  it("백업 복원은 분석 소유권·진행 상태를 이어받지 않는다", () => {
    const record = create();
    const current = updateHandoffAnalysis(project, record.id, record.revision, () => ({ jobId: "fixture", status: "running", pid: process.pid, childPid: process.pid }));
    const restored = rebindRestoredHandoff(current, project, "other");
    expect(restored.analysis).toMatchObject({ status: "interrupted", pid: null, childPid: null });
  });
});
