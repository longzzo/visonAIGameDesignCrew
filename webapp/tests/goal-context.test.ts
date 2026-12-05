import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveHandoff, reviewHandoff, approveHandoff, handoffGoalSeed } from "../server/handoff-store.mjs";
import { createGoalRecord } from "../server/goal-store.mjs";
import { buildGoalContext, previewGoalContext, exportGoalContext } from "../server/goal-context.mjs";
import { goalPrompt } from "../server/goal-ai.mjs";

describe("목표 컨텍스트 예산·Obsidian 선택 저장", () => {
  let temp: string, projectDir: string, vault: string, goal: any;
  const policy = (budgetTokens: number) => fs.writeFileSync(path.join(projectDir, "context-policy.json"), JSON.stringify({ budgetTokens }));
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-context-test-")); vi.stubEnv("VE_DATA_ROOT", temp);
    projectDir = path.join(temp, "workspace/projects/test"); fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, "project.json"), "{}");
    vault = path.join(temp, "vault"); fs.mkdirSync(vault);
    fs.mkdirSync(path.join(temp, "Assets")); fs.writeFileSync(path.join(temp, "Assets/Health.cs"), "health = 100;");
    const draft = saveHandoff("test", { title: "체력", format: "text", text: `목표: 체력 범위 유지\n완료 조건: 음수 금지\n결정: 최댓값 100\n제안: ${"긴 참고 내용 ".repeat(350)}\n테스트: 이전 AI 통과 주장\n제안: 승인하지 않은 비밀 이야기` }, { storeOriginal: true }).record;
    const approved = approveHandoff("test", draft.id, draft.revision, { reviewedCanon: true, canonHash: reviewHandoff("test", draft.id).canonHash, itemIds: draft.items.slice(0, 5).map(item => item.id) });
    goal = createGoalRecord("test", { ...handoffGoalSeed("test", approved.id, approved.revision), workdir: temp, scope: ["Assets/Health.cs"], testPlan: ["체력 검사"] });
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });
  it("목표·완료 조건·실패를 유지하고 긴 참고만 생략하며 실제 프롬프트에도 같은 패킷을 쓴다", () => {
    policy(1000); goal.attempts = [{ error: "체력 음수 오류" }, { status: "implementing" }];
    const result = buildGoalContext(goal);
    expect(result.packetTokens).toBeLessThanOrEqual(1000);
    expect(result.omitted).toEqual(["item-4"]);
    expect(result.text).toContain("체력 음수 오류"); expect(result.text).toContain("최댓값 100");
    const prompt = goalPrompt("implement", goal);
    expect(prompt).toContain("health = 100"); expect(prompt).toContain("체력 음수 오류");
    expect(prompt).not.toContain("긴 참고 내용"); expect(prompt).not.toContain("승인하지 않은 비밀 이야기");
  });
  it("과거 실패를 같은 작업의 최신 시도 및 해당 버전의 호스트 실행과 구분한다", () => {
    goal.attempts = [
      { id: "failed", taskId: "t", error: "공격 간격 불일치", status: "failed" },
      { id: "retry", taskId: "t", status: "passed", afterRevision: "new", evidenceIds: ["e2"] },
      { id: "other", taskId: "another", status: "passed", evidenceIds: ["e3"] },
    ];
    goal.evidence = [{ id: "e2", taskId: "t", attemptId: "retry", source: "host", kind: "tests", runId: "run2", status: "passed", accepted: true, revision: "new" }];
    const preview = previewGoalContext(goal, vault);
    expect(preview.packet.previousFailure).toBe("공격 간격 불일치");
    expect(preview.packet.failureHistory).toMatchObject({ failedAttemptId: "failed", latestAttemptId: "retry",
      latestAttemptStatus: "passed", recordedHostTest: { runId: "run2", accepted: true } });
    goal.evidence[0].revision = "old";
    expect(previewGoalContext(goal, vault).packet.failureHistory.recordedHostTest).toBeNull();
    goal.attempts.push({ id: "retry-again", taskId: "t", status: "implementing", evidenceIds: [] });
    expect(buildGoalContext(goal).packet.failureHistory).toMatchObject({ latestAttemptId: "retry-again", recordedHostTest: null });
  });
  it("예산이 한 항목만 허용하면 앞선 참고 제안보다 승인된 폐기 결정과 출처를 유지한다", () => {
    const proposal = "참고용 전투 연출 ".repeat(70);
    const discarded = "화면 전체 점멸 연출 폐기";
    const draft = saveHandoff("test", { title: "보스 경고 연출", format: "text",
      text: `목표: 경고 연출 검토\n제안: ${proposal}\n폐기: ${discarded}` }, { storeOriginal: true }).record;
    const approved = approveHandoff("test", draft.id, draft.revision, { reviewedCanon: true,
      canonHash: reviewHandoff("test", draft.id).canonHash, itemIds: draft.items.map(item => item.id) });
    goal.plan.handoff = handoffGoalSeed("test", approved.id, approved.revision).handoff;
    const full = buildGoalContext(goal);
    policy(full.packetTokens - 10);
    const preview = previewGoalContext(goal, vault);
    expect(preview.omittedSources).toEqual([{ id: "item-2", messageId: "message-1", line: 2 }]);
    expect(goalPrompt("implement", goal)).toContain(discarded);
    const saved = exportGoalContext(goal, vault, { consent: true, previewHash: preview.previewHash });
    expect(fs.readFileSync(saved.notePath, "utf8")).toContain(discarded);
  });
  it("생략한 항목은 원문 위치만 미리보기와 볼트에 남기고 모델 입력에는 위치 목록을 추가하지 않는다", () => {
    policy(1000);
    const preview = previewGoalContext(goal, vault);
    expect(preview.omittedSources).toEqual([{ id: "item-4", messageId: "message-1", line: 4 }]);
    const saved = exportGoalContext(goal, vault, { consent: true, previewHash: preview.previewHash });
    const note = fs.readFileSync(saved.notePath, "utf8");
    expect(note).toContain("item-4 · message-1 · 4줄");
    expect(note).not.toContain("긴 참고 내용");
    expect(goalPrompt("implement", goal)).not.toContain("omittedSources");
  });
  it("필수 조건이 예산을 넘으면 원문을 자르지 않고 호출 전에 실패한다", () => {
    policy(400); goal.plan.acceptanceCriteria = ["반드시 유지할 조건".repeat(500)];
    expect(() => goalPrompt("plan", goal)).toThrow(/핵심 조건을 자르지/);
  });
  it("정본 변경을 감지하고 원문 출처와 미검증 상태를 유지한다", () => {
    expect(buildGoalContext(goal).warnings).toEqual([]);
    fs.writeFileSync(path.join(projectDir, "GDD.md"), "체력 상한 200으로 변경");
    const result = buildGoalContext(goal);
    expect(result.warnings.join()).toContain("승인 이후");
    expect(result.text).toContain(goal.plan.handoff.originalHash); expect(result.text).toContain("message-1");
    expect(result.text).toContain("unverified");
  });
  it("승인 당시 없던 빈 GDD가 생기면 다시 확인하고 승인 뒤 삭제된 빈 파일도 감지한다", () => {
    const gdd = path.join(projectDir, "GDD.md");
    const missing = previewGoalContext(goal, vault);
    fs.writeFileSync(gdd, "");
    expect(buildGoalContext(goal).warnings.join()).toContain("GDD.md");
    expect(() => exportGoalContext(goal, vault, { consent: true, previewHash: missing.previewHash })).toThrow(/다시 미리/);
    const draft = saveHandoff("test", { title: "빈 GDD 기준", format: "text", text: "목표: 공격 예고 유지" }, { storeOriginal: true }).record;
    const reviewed = reviewHandoff("test", draft.id);
    expect(reviewed.canon.find(file => file.name === "GDD.md")?.exists).toBe(true);
    const approved = approveHandoff("test", draft.id, draft.revision, { reviewedCanon: true, canonHash: reviewed.canonHash, itemIds: draft.items.map(item => item.id) });
    const next = { ...goal, plan: { ...goal.plan, ...handoffGoalSeed("test", approved.id, approved.revision) } };
    expect(buildGoalContext(next).warnings).toEqual([]);
    fs.unlinkSync(gdd);
    expect(buildGoalContext(next).warnings.join()).toContain("GDD.md (파일 없음)");
  });
  it("후속 대기 작업은 볼트에 남기고 전송 예산을 유지하며 변경된 대기열은 새 노트로 보존한다", () => {
    goal.tasks = ["완료", "현재 작업", "후속 검토"].map((title, i) => ({
      id: "task-" + i, title, status: ["completed", "running", "pending"][i], criteria: [], scope: [], evidenceIds: [],
    }));
    const before = previewGoalContext(goal, vault);
    expect(before.remainingTasks.map((t: {title: string}) => t.title)).toEqual(["현재 작업", "후속 검토"]);
    expect(before.text).not.toContain("후속 검토");
    const saved = exportGoalContext(goal, vault, { consent: true, previewHash: before.previewHash });
    const note = fs.readFileSync(saved.notePath, "utf8");
    expect(note).toContain('대기 · task-2 · "후속 검토"');
    goal.tasks[2].title = "변경한 후속 작업";
    const after = previewGoalContext(goal, vault);
    expect(after.packetTokens).toBe(before.packetTokens);
    expect(after.notePath).not.toBe(before.notePath);
    expect(() => exportGoalContext(goal, vault, { consent: true, previewHash: before.previewHash })).toThrow(/다시 미리/);
    exportGoalContext(goal, vault, { consent: true, previewHash: after.previewHash });
    expect(fs.readFileSync(saved.notePath, "utf8")).toBe(note);
  });
  it("미리보기와 미동의 요청은 볼트에 쓰지 않고 원문 전체도 포함하지 않는다", () => {
    const preview = previewGoalContext(goal, vault);
    expect(fs.readdirSync(vault)).toEqual([]);
    expect(preview.text).not.toContain("승인하지 않은 비밀 이야기");
    expect(() => exportGoalContext(goal, vault, { previewHash: preview.previewHash })).toThrow(/동의/);
    expect(fs.readdirSync(vault)).toEqual([]);
  });
  it("같은 노트 중복 저장을 재사용하되 사용자 편집은 덮어쓰지 않는다", () => {
    const preview = previewGoalContext(goal, vault);
    const input = { consent: true, previewHash: preview.previewHash };
    const result = exportGoalContext(goal, vault, input);
    expect(result.duplicate).toBe(false); expect(fs.statSync(result.notePath).nlink).toBe(1);
    expect(exportGoalContext(goal, vault, input).duplicate).toBe(true);
    fs.writeFileSync(result.notePath, "사용자가 편집한 노트");
    expect(() => exportGoalContext(goal, vault, input)).toThrow(/덮어쓰지/);
    expect(fs.readFileSync(result.notePath, "utf8")).toBe("사용자가 편집한 노트");
  });
  it("미리보기 이후 예산·정본·목표·볼트가 바뀌면 재확인을 요구한다", () => {
    const input = { consent: true, previewHash: previewGoalContext(goal, vault).previewHash };
    policy(3000); expect(() => exportGoalContext(goal, vault, input)).toThrow(/다시 미리/);
    policy(2400); fs.writeFileSync(path.join(projectDir, "GDD.md"), "변경");
    expect(() => exportGoalContext(goal, vault, input)).toThrow(/다시 미리/);
    const stalePreview = { consent: true, previewHash: previewGoalContext(goal, vault).previewHash };
    fs.writeFileSync(path.join(projectDir, "GDD.md"), "두 번째 변경");
    expect(() => exportGoalContext(goal, vault, stalePreview)).toThrow(/다시 미리/);
    const current = { consent: true, previewHash: previewGoalContext(goal, vault).previewHash };
    goal.revision++; expect(() => exportGoalContext(goal, vault, current)).toThrow(/다시 미리/);
    expect(() => exportGoalContext(goal, temp, current)).toThrow(/다시 미리/);
  });
  it("볼트 없음은 안내하고 링크 경로를 통한 다른 폴더 쓰기를 차단한다", () => {
    expect(previewGoalContext(goal, null).notePath).toBeNull();
    expect(() => exportGoalContext(goal, null, { consent: true })).toThrow(/볼트가 없/);
    const outside = path.join(temp, "outside"); fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(vault, "VisionEngine"), "junction");
    const input = { consent: true, previewHash: previewGoalContext(goal, vault).previewHash };
    expect(() => exportGoalContext(goal, vault, input)).toThrow(/링크/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});
