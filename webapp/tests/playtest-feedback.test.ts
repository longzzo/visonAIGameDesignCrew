import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import connect from "connect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { outsidePlaytestStatus, playtestApiPlugin } from "../server/playtest-api";
import type { PlaytestReport } from "../shared/playtest-report";
import { cohortResults } from "../shared/playtest-cohort";

let folder: string, base: string, server: http.Server;
const buildGuid = "4".repeat(32);
const direct: PlaytestReport = {
  schema: 1, game: "emberkeeper", sessionId: "3".repeat(32), buildGuid, capture: "player", endedBy: "export",
  durationMs: 700_000, truncated: false,
  events: [
    { kind: "start", atMs: 0, room: 1, value: "", afterDefeat: false },
    { kind: "vent_hit", atMs: 400_137, room: 5, value: "", afterDefeat: false },
    { kind: "returned", atMs: 590_000, room: 2, value: "", afterDefeat: false },
    { kind: "stop", atMs: 700_000, room: 0, value: "", afterDefeat: false },
  ],
};
const makePost = (url: string, payload: unknown) => fetch(url, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
});
const reviewUrl = (sessionId: string) => base + "&feedback=1&id=" + sessionId;
const note = () => ({ id: crypto.randomUUID(), observer: "시험 기록자", category: "readability", note: "가상 관찰 · 배기 예고와 적 예고가 겹칩니다.", eventIndex: 1 });

beforeEach(async () => {
  folder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vision-playtest-feedback-"));
  for (const project of ["first", "second"]) {
    fs.mkdirSync(path.join(folder, project));
    fs.writeFileSync(path.join(folder, project, "project.json"), "{}");
  }
  const middlewares = connect();
  const plugin = playtestApiPlugin(folder);
  if (typeof plugin.configureServer !== "function") throw new Error("Playtest route is unavailable");
  await plugin.configureServer({ middlewares } as Parameters<typeof plugin.configureServer>[0]);
  server = http.createServer(middlewares);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + (server.address() as { port: number }).port + "/api/playtests?project=first";
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  fs.rmSync(folder, { recursive: true, force: true });
});

describe("세션별 팀 의견과 내보내기", () => {
  it("정확한 세션과 이벤트에 의견을 붙이고 자동 기록·충돌·다른 프로젝트를 거절한다", async () => {
    const automatic = { ...direct, capture: "automated", sessionId: "6".repeat(32) };
    expect((await makePost(base, direct)).status).toBe(201);
    expect((await makePost(base, automatic)).status).toBe(201);
    const value = note();
    expect((await makePost(reviewUrl(automatic.sessionId), value)).status).toBe(409);
    expect((await makePost(reviewUrl(direct.sessionId), { ...value, eventIndex: 99 })).status).toBe(400);
    const posted = await makePost(reviewUrl(direct.sessionId), value);
    expect(posted.status).toBe(201);
    expect((await posted.json()).feedback[0]).toMatchObject(value);
    expect((await makePost(reviewUrl(direct.sessionId), value)).status).toBe(200);
    expect((await makePost(reviewUrl(direct.sessionId), { ...value, note: "다른 관찰" })).status).toBe(409);
    expect((await fetch(reviewUrl(direct.sessionId).replace("project=first", "project=second"))).status).toBe(404);
    expect(await (await fetch(base + "&id=" + direct.sessionId + "&download=1")).json()).toEqual(direct);
    const markdown = await (await fetch(base + "&download=team&build=" + buildGuid)).text();
    expect(markdown).toContain("8~12분 1건");
    expect(markdown).toContain("9분 50초");
    expect(markdown).toContain(direct.sessionId);
    expect(markdown).toContain(value.note);
    expect(markdown).toContain("6:40.137 · 배기 피해 · 증기 밸브 회랑 · 이벤트 2");
    expect(markdown).not.toContain(automatic.sessionId);
  });

  it("연결된 플레이 기록이 바뀐 경우 기존 의견을 덮어쓰지 않는다", async () => {
    expect((await makePost(base, direct)).status).toBe(201);
    expect((await makePost(reviewUrl(direct.sessionId), note())).status).toBe(201);
    const directory = path.join(folder, "first", "playtests");
    const reportFile = path.join(directory, direct.sessionId + ".json");
    const notesFile = path.join(directory, direct.sessionId + ".feedback.json");
    const before = fs.readFileSync(notesFile);
    fs.writeFileSync(reportFile, JSON.stringify({ ...direct, endedBy: "quit" }));
    expect((await fetch(reviewUrl(direct.sessionId))).status).toBe(409);
    expect((await makePost(reviewUrl(direct.sessionId), note())).status).toBe(409);
    expect(fs.readFileSync(notesFile)).toEqual(before);
  });
});

describe("외부 참가자 관찰", () => {
  const trial = (mode: "outside" | "test", build = buildGuid) => base + `&trial=${mode}&build=${build}`;
  const draft = (sessionId: string, code = "P-01", revision = 0) => ({ action: "add", revision, sessionId, code,
    observer: "시험 관찰자", retry: "unobserved", note: "첫 불씨를 찾기 전 잠시 멈췄습니다.", firstTime: true, consent: true });

  it("참가자에게 연결된 세션의 첫 귀환으로만 8~12분 분포를 집계한다", async () => {
    const longerSession = { ...direct, durationMs: 900_000,
      events: direct.events.map(event => event.kind === "stop" ? { ...event, atMs: 900_000 } : event) };
    expect((await makePost(base, longerSession)).status).toBe(201);
    expect((await makePost(trial("test"), draft(direct.sessionId))).status).toBe(201);
    const report = await (await fetch(trial("test") + "&download=1")).text();
    expect(report).toContain("8분 미만 0명 · 8~12분 1명 · 12분 초과 0명 · 귀환 기록 없음 0명");
    const outside = await (await fetch(trial("outside") + "&download=1")).text();
    expect(outside).toContain("8분 미만 0명 · 8~12분 0명 · 12분 초과 0명 · 귀환 기록 없음 0명");
    const projectRoot = path.join(folder, "first");
    expect(outsidePlaytestStatus(projectRoot, buildGuid)).toContain("8~12분 0명");
    const external = { ...longerSession, sessionId: "9".repeat(32) };
    expect((await makePost(base, external)).status).toBe(201);
    expect((await makePost(trial("outside"), draft(external.sessionId))).status).toBe(201);
    expect(outsidePlaytestStatus(projectRoot, buildGuid)).toContain("8~12분 1명");
    expect(outsidePlaytestStatus(projectRoot, "1".repeat(32))).toContain("8~12분 0명");
  });

  it("동의·빌드·세션·재도전 이벤트를 대조하고 같은 기록을 두 유형에 쓰지 못하게 한다", async () => {
    const other = { ...direct, sessionId: "6".repeat(32), buildGuid: "5".repeat(32) };
    const flagOnly = { ...direct, sessionId: "8".repeat(32), events: [direct.events[0],
      { kind: "retry", atMs: 121_000, room: 1, value: "", afterDefeat: true }, direct.events.at(-1)!] };
    const automatic = { ...direct, sessionId: "7".repeat(32), capture: "automated" };
    for (const record of [direct, other, flagOnly, automatic]) expect((await makePost(base, record)).status).toBe(201);
    expect((await makePost(trial("test"), { ...draft(direct.sessionId), consent: false })).status).toBe(400);
    for (const id of [other.sessionId, automatic.sessionId]) expect((await makePost(trial("test"), draft(id))).status).toBe(409);
    expect((await makePost(trial("test"), { ...draft(flagOnly.sessionId), retry: "voluntary" })).status).toBe(409);
    expect((await makePost(trial("outside"), draft(direct.sessionId))).status).toBe(201);
    expect((await makePost(trial("outside"), draft(direct.sessionId))).status).toBe(200);
    expect((await makePost(trial("test"), draft(direct.sessionId))).status).toBe(409);
    expect((await makePost(trial("outside", other.buildGuid), draft(other.sessionId, "p-01"))).status).toBe(409);
  });

  it("정확히 2분의 불씨와 미관찰을 구분하고 확인 이전의 관찰을 보존한다", async () => {
    const observations = [119_999, 120_000, 120_001, null, 100_000];
    const sessions = observations.map((firstEmberMs, index) => ({ ...direct, sessionId: String(index + 1).repeat(32),
      durationMs: firstEmberMs === null ? 60_000 : 180_000, events: [direct.events[0],
        ...(firstEmberMs === null ? [] : [{ kind: "first_ember", atMs: firstEmberMs, room: 1, value: "", afterDefeat: false },
          { kind: "defeat", atMs: 150_000, room: 1, value: "", afterDefeat: false }, { kind: "retry", atMs: 151_000, room: 1, value: "", afterDefeat: true }]),
        { ...direct.events.at(-1)!, atMs: firstEmberMs === null ? 60_000 : 180_000 }] }));
    for (const [index, record] of sessions.entries()) {
      expect((await makePost(base, record)).status).toBe(201);
      const saved = await makePost(trial("test"), { ...draft(record.sessionId, "P-0" + index, index),
        retry: index < 2 ? "voluntary" : index === 2 ? "no_voluntary" : "unobserved" });
      expect(saved.status).toBe(201);
    }
    const get = async () => (await (await fetch(trial("test"))).json()).cohort;
    const before = await get();
    expect(cohortResults(before)).toMatchObject({ collected: 5, emberSuccess: 3, emberUnknown: 1, retrySuccess: 2,
      emberStatus: "관찰 확인 대기", retryStatus: "관찰 확인 대기" });
    const change = { ...draft(sessions[4].sessionId, "P-04", 5), action: "amend", retry: "voluntary", note: "화면을 다시 보고 자발 재도전을 확인했습니다." };
    expect((await makePost(trial("test"), { ...change, revision: 4 })).status).toBe(409);
    expect((await makePost(trial("test"), change)).status).toBe(201);
    const after = await get();
    expect(cohortResults(after)).toMatchObject({ retrySuccess: 3, retryStatus: "충족" });
    expect(after.participants[4].observations.map((item: { retry: string }) => item.retry)).toEqual(["unobserved", "voluntary"]);
    const md = await (await fetch(trial("test") + "&download=1")).text();
    expect(md).toContain("기능 시험 기록");
    expect(md).toContain("귀환 기록 없음 5명");
    expect(md).toContain("SHA-256");
    expect(md).toContain(change.note);
    const team = await (await fetch(base + "&download=team&build=" + buildGuid)).text();
    expect(team).toContain("직접 플레이 세션 0건");
    expect(team).not.toContain(sessions[0].sessionId);
    expect((await makePost(reviewUrl(sessions[0].sessionId), note())).status).toBe(409);
    expect((await (await fetch(base)).json()).sessions.every((item: { cohortTest?: true }) => item.cohortTest)).toBe(true);
  });
});
