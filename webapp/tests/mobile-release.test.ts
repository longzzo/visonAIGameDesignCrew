import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import connect from "connect";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MOBILE_RULES, createMobileCandidate, mobileCandidateView, updateMobileCandidate } from "../server/mobile-release";
import { steamReleaseApiPlugin } from "../server/steam-release-api";
import { EMPTY_MOBILE_SCOPE, type MobileCandidateView } from "../shared/mobile-release";

let root: string, url: string, server: http.Server;
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vision-mobile-release-"));
  const projects = path.join(root, "projects");
  fs.mkdirSync(path.join(projects, "game"), { recursive: true });
  fs.writeFileSync(path.join(projects, "game", "project.json"), "{}");
  const middlewares = connect();
  const plugin = steamReleaseApiPlugin(root, projects);
  if (typeof plugin.configureServer !== "function") throw new Error("Release route is unavailable");
  await plugin.configureServer({ middlewares } as Parameters<typeof plugin.configureServer>[0]);
  server = http.createServer(middlewares);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/mobile-release?project=game`;
});
afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  fs.rmSync(root, { recursive: true, force: true });
});

const baseScope = { ...EMPTY_MOBILE_SCOPE, appId: "com.emberkeeper.game", buildLabel: "emberkeeper release fixture",
  artifactSha256: "2".repeat(64), regions: "KR", submissionDate: "2026-12-20", billing: "store", runtimeAi: "no", aiPersonalData: "no", externalBeta: "no" };
const post = (body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
async function expectCandidate(response: Promise<Response>, status: number): Promise<MobileCandidateView> {
  const result = await response;
  const body = await result.json();
  expect(result.status, JSON.stringify(body)).toBe(status);
  return body.candidate;
}

it("Android 제출을 분야별로 검토하고 지역과 빌드 변경의 영향을 다시 연다", async () => {
  let candidate = await expectCandidate(post({ action: "create", store: "play", mode: "test" }), 201);
  const payload = (action: string, input: object = {}) => ({ action, id: candidate.id, revision: candidate.revision,
    reviewer: "격리 시험 QA", evidence: "가상 심사 서류", ...input });
  const scope = { ...baseScope, account: "new-personal", androidApi: 35, closedTesters: 11, closedDays: 14 };
  candidate = await expectCandidate(post(payload("scope", { scope })), 200);
  for (const rule of ["play-api", "play-closed"]) expect((await post(payload("review", { rule, result: "pass" }))).status).toBe(409);
  expect((await post(payload("milestone", { stage: "submitted" }))).status).toBe(409);
  candidate = await expectCandidate(post(payload("scope", { scope: { ...scope, androidApi: 36, closedTesters: 12 } })), 200);
  for (const item of candidate.checks.filter(check => check.state !== "na")) {
    candidate = await expectCandidate(post(payload("review", { rule: item.id, result: "pass" })), 200);
  }
  expect(candidate.ready).toBe(true);
  for (const stage of ["internal", "submitted", "returned"] as const) {
    candidate = await expectCandidate(post(payload("milestone", { stage })), 200);
    expect(candidate.currentStage).toBe(stage);
  }
  candidate = await expectCandidate(post(payload("scope", { scope: { ...candidate.scope, regions: "US,KR" } })), 200);
  expect(candidate.checks.find(check => check.id === "play-api")?.state).toBe("pass");
  expect(candidate.checks.find(check => check.id === "play-age")?.state).toBe("review");
  expect(candidate.currentStage).toBeUndefined();
  candidate = await expectCandidate(post(payload("scope", { scope: { ...candidate.scope, artifactSha256: "c".repeat(64) } })), 200);
  expect(candidate.checks.find(check => check.id === "play-api")?.state).toBe("review");
  expect(candidate.milestones).toHaveLength(3);
  const report = await (await fetch(url + "&download=" + candidate.id)).text();
  expect(report).toContain("시험 기록");
  expect(report).toContain("반려·수정 요청 확인");
  expect(report).toContain(scope.artifactSha256);
  expect(report).toContain("당시 제출 예정 2026-12-20 · 지역 KR");
});

it("iOS의 현행·예고 기준과 외부 베타, AI 개인정보 여부를 각각 적용한다", () => {
  const candidate = createMobileCandidate({ store: "ios", mode: "test" }, "fixture", 1);
  const scope = { ...baseScope, account: "organization", xcode: 26, iosSdk: 26, iosDeployment: 14, externalBeta: "yes", aiPersonalData: "yes" };
  let current = updateMobileCandidate(candidate, { action: "scope", revision: 0, scope }, 2);
  let view = mobileCandidateView(current);
  expect(view.checks.find(row => row.id === "ios-sdk-upcoming")?.state).toBe("na");
  expect(view.checks.find(row => row.id === "ios-sdk")?.state).toBe("pending");
  expect(view.checks.find(row => row.id === "play-api")).toBeUndefined();
  current = updateMobileCandidate(current, { action: "scope", revision: 1, scope: { ...scope, submissionDate: "2027-04-10", iosSdk: 27 } }, 3);
  view = mobileCandidateView(current);
  expect(view.checks.find(row => row.id === "ios-sdk-upcoming")?.state).toBe("blocked");
  expect(view.checks.find(row => row.id === "ios-beta")?.state).toBe("pending");
  expect(view.checks.find(row => row.id === "ios-ai-data")?.state).toBe("pending");
  const reviewed = updateMobileCandidate(current, { action: "review", revision: 2, reviewer: "QA", evidence: "가상 답안", result: "pass", rule: "ios-data" }, 4);
  expect(mobileCandidateView(reviewed).checks.find(row => row.id === "ios-data")?.state).toBe("pass");
  const changed = MOBILE_RULES.map(row => row.id === "ios-data" ? { ...row, edition: "new-policy-fixture" } : row);
  expect(mobileCandidateView(reviewed, changed).checks.find(row => row.id === "ios-data")?.state).toBe("review");
});

it.each([["play", "play-api"], ["ios", "ios-sdk"]])("%s 보고서에서 보류와 재검토 당시의 빌드를 구분한다", async (store, rule) => {
  let candidate = await expectCandidate(post({ action: "create", store, mode: "test" }), 201);
  const update = async (action: string, fields: object) => {
    candidate = await expectCandidate(post({ action, id: candidate.id, revision: candidate.revision, reviewer: "검토자", ...fields }), 200);
  };
  const scope = { ...baseScope, account: "organization", androidApi: 36, xcode: 26, iosSdk: 26 };
  await update("scope", { scope });
  await update("review", { rule, result: "hold", evidence: "빌드 A 보류 근거" });
  await update("scope", { scope: { ...scope, buildLabel: "교체 빌드", artifactSha256: "a".repeat(64) } });
  await update("review", { rule, result: "pass", evidence: "빌드 B 확인 근거" });
  const report = await (await fetch(url + "&download=" + candidate.id)).text();
  const history = report.split("## 항목별 검토 이력")[1];
  expect(history).toContain("빌드 A 보류 근거\n  - 당시 빌드 · " + scope.appId + " · " + scope.buildLabel + " · SHA-256 " + scope.artifactSha256);
  expect(history).toContain("빌드 B 확인 근거\n  - 당시 빌드 · " + scope.appId + " · 교체 빌드 · SHA-256 " + "a".repeat(64));
});
