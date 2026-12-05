import { expect, it } from "vitest";
import { steamSupportMarkdown, updateSteamSupport } from "../server/steam-support";
import type { SteamCandidateView } from "../shared/steam-release";
import { steamIssueStatus, type SteamSupportLog } from "../shared/steam-support";

const baseline = { candidateId: "base", buildGuid: "a".repeat(32), zipSha256: "1".repeat(64) };
const target = { candidateId: "target", buildGuid: "b".repeat(32), zipSha256: "2".repeat(64) };
const log: SteamSupportLog = { schema: 1, appId: "77", mode: "test", baseline, issues: [] };

function evidence() {
  const candidate = (build: typeof baseline, approval: boolean) => ({
    id: build.candidateId, revision: 8, scope: { appId: "77" }, buildLinked: true, localApprovalCurrent: approval,
    build: { buildGuid: build.buildGuid, bundle: { sha256: build.zipSha256 } },
  }) as SteamCandidateView;
  const builds = new Map([[baseline.candidateId, candidate(baseline, false)], [target.candidateId, candidate(target, true)]]);
  const session = (id: string, build: typeof baseline, capture: "automated" | "player") => ({
    sessionId: id, buildGuid: build.buildGuid, capture, truncated: false, sha256: "e".repeat(64),
  });
  const sessions = [session("problem", baseline, "player"), session("rollback", baseline, "player"),
    session("automated", target, "automated"), session("fixed", target, "player")];
  return {
    builds, build: async (id: unknown) => builds.get(String(id)) ?? null,
    session: (id: unknown) => sessions.find(item => item.sessionId === id) as ReturnType<Parameters<typeof updateSteamSupport>[2]["session"]> ?? null,
  };
}

it("서로 다른 ZIP의 검증 증거만 기록하고 수정 통과 뒤 원복을 연습한다", async () => {
  const find = evidence();
  const opened = await updateSteamSupport(log, { action: "issue-add", title: "진행 문제", category: "progress", owner: "담당자",
    reproduction: "문을 통과한 뒤 이어하기 확인", sessionId: "problem" }, find, 10);
  const issueId = opened.issues[0].id;
  const info = { issueId, reviewer: "시험 검토자", observation: "같은 재현 경로를 확인", outcome: "pass" };
  const fix = { ...info, action: "fix-test", candidateId: target.candidateId };
  const rollback = { ...info, action: "rollback-test" };
  await expect(updateSteamSupport(opened, { ...rollback, sessionId: "rollback" }, find, 20)).rejects.toThrow("통과를 먼저");
  await expect(updateSteamSupport(opened, { ...fix, candidateId: baseline.candidateId, sessionId: "problem" }, find, 20)).rejects.toThrow("다른 수정");
  await expect(updateSteamSupport(opened, { ...fix, sessionId: "automated" }, find, 20)).rejects.toThrow("직접 플레이");
  const failed = await updateSteamSupport(opened, { ...fix, outcome: "fail", sessionId: "automated" }, find, 21);
  expect(steamIssueStatus(failed.issues[0])).toBe("수정 재검증 필요");
  const patched = await updateSteamSupport(failed, { ...fix, sessionId: "fixed" }, find, 22);
  await expect(updateSteamSupport(patched, { ...rollback, sessionId: "problem" }, find, 23)).rejects.toThrow("별도 검증");
  const checked = await updateSteamSupport(patched, { ...rollback, sessionId: "rollback" }, find, 24);
  expect(steamIssueStatus(checked.issues[0])).toBe("원복 연습 확인");
  expect(checked.issues[0].checks.map(check => check.build.zipSha256)).toEqual([target.zipSha256, target.zipSha256, baseline.zipSha256]);
  expect(steamSupportMarkdown(checked)).toContain("시험 기록");
  expect(steamSupportMarkdown(checked)).toContain("승인 개정 8");
});

it("승인되지 않은 후보나 AppID가 달라진 수정 ZIP으로 결과를 통과 처리하지 않는다", async () => {
  const find = evidence();
  const opened = await updateSteamSupport(log, { action: "issue-add", title: "진행 문제", category: "progress", owner: "담당자", reproduction: "재현" }, find, 10);
  const build = find.builds.get(target.candidateId)!;
  const request = { action: "fix-test", issueId: opened.issues[0].id, candidateId: target.candidateId, sessionId: "fixed", outcome: "pass" };
  build.localApprovalCurrent = false;
  await expect(updateSteamSupport(opened, request, find, 20)).rejects.toThrow("내부 승인");
  build.scope.appId = "88";
  await expect(updateSteamSupport(opened, request, find, 20)).rejects.toThrow("같은 AppID");
});
