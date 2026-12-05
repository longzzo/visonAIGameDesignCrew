import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveHandoff, reviewHandoff, approveHandoff, handoffGoalSeed, handoffContext, rebindRestoredHandoff } from "../server/handoff-store.mjs";
import { createGoalRecord, listGoalRecords, approveGoalPlan } from "../server/goal-store.mjs";
import { compareGoalHandoff } from "../server/handoff-code.mjs";
import { goalPrompt } from "../server/goal-ai.mjs";

describe("승인된 대화에서 목표 전환·코드 대조", () => {
  let temp: string, approved: any;
  const project = "test";
  const goalPlan = () => ({ ...handoffGoalSeed(project, approved.id, approved.revision), workdir: temp, scope: ["Assets/Health.cs"], testPlan: ["Unity 체력 검사"] });
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-handoff-goal-")); vi.stubEnv("VE_DATA_ROOT", temp);
    fs.mkdirSync(path.join(temp, "workspace/projects/test"), { recursive: true }); fs.writeFileSync(path.join(temp, "workspace/projects/test/project.json"), "{}");
    fs.mkdirSync(path.join(temp, "Assets")); fs.writeFileSync(path.join(temp, "Assets/Health.cs"), "public int health = 100;");
    const record = saveHandoff(project, { title: "체력 작업", format: "text", text: "목표: 체력 범위 유지\n완료 조건: 체력 0 이상\n변경: Assets/Health.cs 구현 완료\n테스트: 전체 통과\n제안: 전송하지 않을 비공개 대화" }, { storeOriginal: true }).record;
    approved = approveHandoff(project, record.id, record.revision, { canonHash: reviewHandoff(project, record.id).canonHash, reviewedCanon: true, itemIds: record.items.slice(0, 4).map(item => item.id) });
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });
  it("긴 정본의 끝까지 열람하며 이전 검토 이후의 변경도 식별한다", () => {
    const file = path.join(temp, "workspace/projects/test/GDD.md");
    const text = "가".repeat(25000) + "최종 전투 조건";
    fs.writeFileSync(file, text);
    const preview = reviewHandoff(project, approved.id);
    expect(preview.canon[0]).toMatchObject({ truncated: true, text: text.slice(0, 24000) });
    const full = reviewHandoff(project, approved.id, "GDD.md");
    expect(full.canon[0]).toMatchObject({ truncated: false, text });
    expect(full.canonHash).toBe(preview.canonHash);
    fs.appendFileSync(file, " 수정");
    expect(reviewHandoff(project, approved.id, "GDD.md").canonHash).not.toBe(full.canonHash);
  });
  it("완료 조건과 출처를 초안으로 가져오되 승인·실행·완료는 상속하지 않는다", () => {
    const goal = createGoalRecord(project, goalPlan());
    expect(goal.plan.acceptanceCriteria).toEqual(["체력 0 이상"]);
    expect(goal.plan.handoff?.originalHash).toBe(approved.source.originalHash);
    expect(goal).toMatchObject({ status: "draft", approval: null, evidence: [], attempts: [] });
  });
  it("같은 인수인계·작업 폴더로 다시 전환해도 목표를 중복 생성하지 않는다", () => {
    const first = createGoalRecord(project, goalPlan());
    const second = createGoalRecord(project, { ...goalPlan(), title: "다시 누름" });
    expect(first.id).toBe(second.id); expect(listGoalRecords(project)).toHaveLength(1);
  });
  it("실행 프롬프트에는 승인 항목·원문 출처만 넣고 미승인 대화는 제외한다", () => {
    const goal = createGoalRecord(project, goalPlan());
    const prompt = goalPrompt("plan", goal);
    expect(prompt).toContain("미검증"); expect(prompt).toContain(approved.source.originalHash);
    expect(prompt).toContain("Assets/Health.cs 구현 완료"); expect(prompt).not.toContain("전송하지 않을 비공개 대화");
  });
  it("조작한 출처 해시·미승인 항목·낡은 버전은 차단한다", () => {
    const plan = goalPlan();
    expect(() => createGoalRecord(project, { ...plan, handoff: { ...plan.handoff, originalHash: "0".repeat(64) } })).toThrow(/변경/);
    expect(() => createGoalRecord(project, { ...plan, handoff: { ...plan.handoff, itemIds: ["item-5"] } })).toThrow(/승인/);
    expect(() => handoffGoalSeed(project, approved.id, 1)).toThrow(/변경/);
  });
  it("완료 주장만 승인한 대화는 새 개발 목표로 자동 승격하지 않는다", () => {
    const record = saveHandoff(project, { title: "완료", format: "text", text: "테스트: 모든 테스트 통과" }, { storeOriginal: true }).record;
    const selected = approveHandoff(project, record.id, record.revision, { canonHash: reviewHandoff(project, record.id).canonHash, reviewedCanon: true, itemIds: ["item-1"] });
    expect(() => handoffGoalSeed(project, selected.id, selected.revision)).toThrow(/완료 주장/);
  });
  it("컨텍스트 예산을 넘으면 핵심 조건을 조용히 잘라내지 않는다", () => {
    expect(() => handoffContext(project, goalPlan().handoff, 10)).toThrow(/자르지/);
  });
  it("파일·문자열 일치를 보여도 완료 주장·테스트는 미검증으로 유지한다", () => {
    const goal = createGoalRecord(project, goalPlan());
    const comparison = compareGoalHandoff(goal, [{ itemId: "item-3", path: "Assets/Health.cs", excerpt: "health = 100" }]);
    expect(comparison.facts[0]).toMatchObject({ fileExists: true, excerptMatches: true, claimStatus: "unverified" });
    expect(comparison.files[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(listGoalRecords(project)[0]).toMatchObject({ status: "draft", evidence: [] });
  });
  it("미리보기 한도를 넘는 위치에서도 첫 일치 줄을 반환하고 테스트 주장은 미검증으로 남긴다", () => {
    fs.writeFileSync(path.join(temp, "Assets/Health.cs"), "x".repeat(4100) + "\r\n// note\rhealth = 100\nhealth = 100");
    const goal = createGoalRecord(project, goalPlan());
    const result = compareGoalHandoff(goal, [{ itemId: "item-4", path: "Assets/Health.cs", excerpt: "health = 100" }]);
    expect(result.files[0].truncated).toBe(true);
    expect(result.facts[0]).toMatchObject({ itemId: "item-4", matchLine: 3, excerptMatches: true, claimStatus: "unverified" });
  });
  it("없는 파일·불일치·범위 밖 접근을 구분한다", () => {
    const goal = createGoalRecord(project, { ...goalPlan(), scope: ["Assets/Health.cs", "Assets/Missing.cs"] });
    const result = compareGoalHandoff(goal, [{ itemId: "item-3", path: "Assets/Missing.cs" }, { itemId: "item-3", path: "Assets/Health.cs", excerpt: "health = 200" }]);
    expect(result.facts[0].fileExists).toBe(false); expect(result.facts[1].excerptMatches).toBe(false);
    expect(() => compareGoalHandoff(goal, [{ itemId: "item-3", path: "../outside.txt" }])).toThrow();
    expect(() => compareGoalHandoff(goal, [{ itemId: "item-3", path: "private.txt" }])).toThrow(/범위 밖/);
  });
  it("코드가 바뀌면 새 파일 버전을 보여주며 복원 후 승인은 다시 요구한다", () => {
    const goal = createGoalRecord(project, goalPlan()); const before = compareGoalHandoff(goal);
    fs.writeFileSync(path.join(temp, "Assets/Health.cs"), "public int health = 200;");
    expect(compareGoalHandoff(goal).workspaceRevision).not.toBe(before.workspaceRevision);
    const restored = rebindRestoredHandoff(approved, project, project);
    fs.writeFileSync(path.join(temp, "workspace/projects/test/handoffs", `${approved.id}.json`), JSON.stringify(restored));
    expect(() => approveGoalPlan(project, goal.id, goal.revision, goal.planHash)).toThrow(/승인/);
  });
});
