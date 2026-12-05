// 이전·현재 패키지를 같은 임시 프로필로 실행해 프로젝트 데이터의 양방향 호환성을 확인한다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";

const [oldPath, newPath, output] = process.argv.slice(2);
const checkAttachment = process.argv.slice(5).includes("--check-attachment");
const checkMesh = process.argv.slice(5).includes("--check-mesh-review");
const assetArgument = process.argv.slice(5).find(value => value.startsWith("--asset-record="));
const assetFixture = assetArgument && JSON.parse(fs.readFileSync(assetArgument.slice("--asset-record=".length), "utf8"));
if (checkMesh && !assetFixture?.approval) throw new Error("메시 승인 시험 자료가 필요합니다.");
if (!oldPath || !newPath || !output) throw new Error("이전 앱 exe, 현재 앱 exe, 결과 JSON 경로가 필요합니다.");
const [older, newer] = [oldPath, newPath].map(file => fs.realpathSync(file));
const hash = value => createHash("sha256").update(value).digest("hex");
const executables = [older, newer].map(file => ({ file, sha256: hash(fs.readFileSync(file)) }));
assert.notEqual(executables[0].sha256, executables[1].sha256);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "vision-engine-profile-upgrade-"));
const mcp = path.join(profile, "mcp.json");
fs.writeFileSync(mcp, '{"servers":[],"assignments":{}}');
const browserDriver = createRequire(new URL("../webapp/package.json", import.meta.url))("puppeteer-core");
async function port() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return value;
}
const stages = [];
async function launch(executable, stage, verify) {
  const runtime = await port();
  let debug = await port();
  while (debug === runtime) debug = await port();
  const url = "http://127.0.0.1:" + runtime;
  const app = spawn(executable, ["--remote-debugging-port=" + debug], {
    stdio: "ignore", windowsHide: true, env: { ...process.env,
      VE_USER_DATA_DIR: profile, VE_RUNTIME_PORT: String(runtime), VE_DISABLE_UPDATES: "1",
      VE_SKIP_DATA_MIGRATION: "1", VE_SKIP_OPENCLAW_SETUP: "1", VE_SKIP_OPENCLAW_GATEWAY: "1",
      VE_OPENCLAW_HOME: profile, OPENCLAW_STATE_DIR: path.join(profile, "openclaw"),
      OPENCLAW_CONFIG_PATH: path.join(profile, "openclaw.json"), VE_MCP_CONFIG: mcp,
      VE_VAULT_DIR: path.join(profile, "vault"),
    },
  });
  const exited = once(app, "exit");
  let browser;
  try {
    let ready = false;
    for (let i = 0; i < 150 && !ready; i++) {
      assert.equal(app.exitCode, null, "앱이 준비 전에 종료됐습니다.");
      ready = await fetch(url + "/api/health", { signal: AbortSignal.timeout(2000) }).then(r => r.ok, () => false);
      if (!ready) await delay(300);
    }
    assert(ready, "앱 준비 시간 초과");
    browser = await browserDriver.connect({ browserURL: "http://127.0.0.1:" + debug });
    const target = await browser.waitForTarget(t => t.type() === "page" &&
      [url, "http://localhost:" + runtime].some(origin => t.url().startsWith(origin + "/")));
    const page = await target.page();
    await page.waitForFunction(() => !!window.veDesktop?.getUpdateState);
    const version = await page.evaluate(async () => (await window.veDesktop.getUpdateState()).currentVersion);
    async function api(route, body) {
      const options = body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {};
      const r = await fetch(url + "/api/" + route, options);
      assert(r.ok, route + " " + r.status);
      return r.json();
    }
    await verify(api, url, page);
    stages.push({ stage, version });
  } finally {
    try { if (browser) await browser.close(); }
    finally { if (app.exitCode === null) app.kill(); await exited; }
  }
}
const name = "업데이트 검증 " + randomUUID();
let project, gddBody;
let assetDigest;
const reports = [];
let attachment;
let restoredArt;
async function verifyAttachment(url) {
  const response = await fetch(url + "/api/chat-files?" + new URLSearchParams({ project, agent: "art", id: attachment.id }));
  assert.equal(response.status, 200);
  assert.equal(hash(Buffer.from(await response.arrayBuffer())), attachment.sha256);
}
async function saveReport(api, title) {
  const markdown = "## " + title + "\n\n프로젝트 " + name;
  const saved = await api("reports?project=" + project, { agent: "pm", kind: "report", title, markdown });
  assert(saved.ok && saved.ts);
  reports.push({ ts: saved.ts, sha256: hash(markdown), title });
}
async function check(api) {
  if (assetFixture) {
    const { record } = await api("asset-pipeline?" + new URLSearchParams({ project, id: assetFixture.id }));
    assert.equal(record.project, project);
    assert.deepEqual(record.candidates, assetFixture.candidates);
    assert.deepEqual(record.history, assetFixture.history);
    assert.deepEqual(record.approval, assetFixture.approval);
    const digest = hash(JSON.stringify(record));
    if (assetDigest) assert.equal(digest, assetDigest);
    assetDigest = digest;
  }
  assert((await api("projects")).projects.some(p => p.id === project && p.name === name));
  assert.equal((await api("gdd?project=" + project)).markdown, gddBody);
  const route = "reports?project=" + project;
  const list = (await api(route)).reports;
  for (const expected of reports) {
    assert(list.some(r => r.ts === expected.ts && r.title === expected.title));
    const doc = await api(route + "&ts=" + expected.ts);
    assert.equal(hash(doc.markdown), expected.sha256);
  }
}
await launch(older, "기존 버전 작성", async api => {
  const created = await api("projects", { name });
  assert(created.ok && created.id);
  project = created.id;
  if (assetFixture) {
    assert.match(assetFixture.id, /^asset-[a-f0-9-]+$/);
    const folder = path.join(profile, "vision-engine-data", "workspace", "projects", project, "asset-pipeline");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, assetFixture.id + ".json"), JSON.stringify({ ...assetFixture, project }), { flag: "wx" });
  }
  const route = "gdd?project=" + project;
  const original = await api(route);
  gddBody = "# 보스 공격 예고\n\n" + name;
  await api(route, { markdown: gddBody, expectedRevision: original.revision });
  await saveReport(api, "업데이트 전 아트 검토");
  await check(api);
});
await launch(newer, "새 버전 읽기와 추가 작성", async (api, url) => {
  await check(api);
  const route = "gdd?project=" + project;
  const before = await api(route);
  gddBody += "\n\n리터치 의견 반영";
  await api(route, { markdown: gddBody, expectedRevision: before.revision });
  await saveReport(api, "업데이트 후 리터치 검토");
  if (checkAttachment) {
    const filename = "보스 리터치 의견.md";
    const bytes = Buffer.from("# 보스 리터치\r\n공격 예고 색을 주황으로 변경\r\n");
    const params = new URLSearchParams({ project, agent: "art", name: filename });
    const uploaded = await fetch(url + "/api/chat-files?" + params, { method: "POST", body: bytes });
    assert(uploaded.ok, "첨부 업로드 실패 " + uploaded.status);
    const { file } = await uploaded.json();
    assert.equal(file.name, filename);
    attachment = { name: filename, id: file.id, sha256: hash(bytes) };
    await verifyAttachment(url);
  }
  await check(api);
});
await launch(older, "이전 버전으로 복귀", async (api, url) => {
  await check(api);
  if (checkAttachment) await verifyAttachment(url);
});
await launch(newer, "새 버전으로 재실행", async (api, url, page) => {
  await check(api);
  if (checkAttachment) await verifyAttachment(url);
  if (assetFixture) {
    const archive = await fetch(url + "/api/backup/export?" + new URLSearchParams({ project }));
    assert.equal(archive.status, 200);
    const response = await fetch(url + "/api/backup/import", {
      method: "POST", headers: { "Content-Type": "application/vnd.vision-engine.backup" }, body: await archive.arrayBuffer(),
    });
    assert(response.ok, "백업 복원 실패 " + response.status);
    const { imported } = await response.json();
    const restored = imported[0].id;
    assert(restored && restored !== project);
    const { record } = await api("asset-pipeline?" + new URLSearchParams({ project: restored, id: assetFixture.id }));
    assert.deepEqual(record.candidates, assetFixture.candidates);
    assert.equal(record.project, restored);
    assert.equal(record.status, record.candidates.length ? "review" : "draft");
    assert.equal(record.approval, null);
    assert.equal(record.prefabTarget, undefined);
    assert.deepEqual(record.history.slice(0, -1), assetFixture.history);
    assert.equal(record.history.at(-1)?.action, "restored_requires_review");
    assert.equal(record.history.at(-1)?.candidateId, assetFixture.approval?.candidateId);
    const images = [];
    for (const candidate of record.candidates) {
      const bytes = Buffer.from(candidate.base64, "base64");
      assert.equal(hash(bytes), candidate.raster.sha256);
      const size = await page.evaluate(async ({ base64, mime }) => {
        const image = new Image();
        image.src = "data:" + mime + ";base64," + base64;
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      }, { base64: candidate.base64, mime: candidate.raster.mime });
      assert.deepEqual(size, [candidate.raster.width, candidate.raster.height]);
      images.push({ name: candidate.name, sha256: hash(bytes), bytes: bytes.length, size, parent: candidate.retouch?.parentId });
    }
    const sources = [];
    for (const source of assetFixture.editableSources ?? []) {
      const query = new URLSearchParams({ project: restored, id: assetFixture.id, source: source.candidateId });
      const download = await fetch(url + "/api/asset-pipeline?" + query);
      assert.equal(download.status, 200, source.name);
      const bytes = Buffer.from(await download.arrayBuffer());
      assert.equal(bytes.length, source.bytes, source.name);
      assert.equal(hash(bytes), source.sha256, source.name);
      if (checkMesh) {
        const ext = path.extname(source.name).toLowerCase();
        assert([".psd",".obj"].includes(ext));
        fs.writeFileSync(path.join(profile, "source-"+sources.length+ext), bytes, {flag:"wx"});
      }
      sources.push({ name: source.name, candidateId: source.candidateId, bytes: bytes.length, sha256: source.sha256 });
    }
    restoredArt = { project: restored, images, sources, status: record.status,
      previousApproval: record.history.at(-1)?.candidateId, approval: record.approval,
      historyPreserved: true, prefabTargetDetached: true };
    if (checkMesh) {
      const candidateId = assetFixture.approval.candidateId;
      const mesh = sources.find(s=>s.candidateId===candidateId && /\.obj$/i.test(s.name));
      assert(mesh && record.history.some(e=>e.action==="mesh_review" && e.meshHash===mesh.sha256 && e.decision==="approved"));
      const route = "asset-pipeline?" + new URLSearchParams({project:restored});
      const workdir = path.join(profile,"VisionEngineArtRetouchLab");
      fs.mkdirSync(path.join(workdir,"Assets"),{recursive:true});
      fs.mkdirSync(path.join(workdir,"ProjectSettings"));
      fs.writeFileSync(path.join(workdir,"ProjectSettings","ProjectVersion.txt"),"m_EditorVersion: 6000.3.10f1\n");
      const common = {id:record.id, candidateId, author:"자동 복구 시험",notes:"격리된 시험 자료"};
      const image = await api(route,{...common,action:"approve",revision:record.revision,confirmed:true,styleReviewed:true,acknowledgeLicense:true});
      const preview = {id:record.id,action:"unity-preview",revision:image.record.revision,workdir,includeMesh:true};
      const denied = await fetch(url+"/api/"+route,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(preview)});
      const reason = (await denied.json()).error;
      assert(!denied.ok && reason.includes("OBJ 승인"));
      const review = await api(route,{...common,action:"review-mesh",revision:image.record.revision,decision:"approved",meshHash:mesh.sha256});
      const ready = await api(route,{...preview,revision:review.record.revision});
      assert(ready.preview.files.some(f=>f.sha256===mesh.sha256));
      const copied = await api(route,{...preview, action:"unity-transfer", revision:review.record.revision,
        confirmed:true, previewHash:ready.preview.previewHash});
      const transfer = copied.record.transfers.at(-1);
      assert.equal(transfer.candidateId, candidateId);
      assert.equal(hash(fs.readFileSync(path.join(workdir,transfer.meshPath))),mesh.sha256);
      restoredArt.meshReview = {reason, afterReview:transfer.meshPath, copied:true, sha256:mesh.sha256};
    }
  }
});
assert.notEqual(stages[0].version, stages[1].version);
assert.equal(stages[0].version, stages[2].version);
assert.equal(stages[1].version, stages[3].version);
const result = { at: new Date().toISOString(), scope: "격리 프로필 · 패키지 실행 파일 전환", stages,
  executables, profile, project, reports, attachment, restoredArt, finalGddSha256: hash(gddBody),
  asset: assetFixture && { id: assetFixture.id, versions: assetFixture.candidates.length, historyEntries: assetFixture.history.length, sha256: assetDigest } };
fs.writeFileSync(output, JSON.stringify(result, null, 2));
console.log("프로젝트·기획서·보고서 호환성 검증 통과", output);
