import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCanvas } from "@napi-rs/canvas";

const webapp = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtimeWebapp = process.env.VE_SMOKE_WEBAPP_ROOT ? path.resolve(process.env.VE_SMOKE_WEBAPP_ROOT) : webapp;
const repo = path.resolve(runtimeWebapp, "..");
const data = fs.mkdtempSync(path.join(os.tmpdir(), "vision-engine-smoke-"));
const testVault = path.join(data, "test-vault");
let comfyMock;
fs.mkdirSync(testVault);
const testMcp = path.join(data, "mcp.test.json");
fs.writeFileSync(testMcp, JSON.stringify({ servers: [], assignments: { _default: [] } }));

const port = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => {
    const address = probe.address();
    probe.close(() => resolve(address.port));
  });
});

const startRuntime = () => spawn(process.execPath, [path.join(runtimeWebapp, "dist-server", "runtime.mjs")], {
  cwd: runtimeWebapp,
  windowsHide: true,
  env: {
    ...process.env,
    VE_REPO_ROOT: repo,
    VE_WEBAPP_ROOT: runtimeWebapp,
    VE_DATA_ROOT: data,
    VE_VAULT_DIR: testVault,
    VE_MCP_CONFIG: testMcp,
    VE_UNITY_DIR: "",
    VE_OPENCLAW_HOME: data,
    OPENCLAW_CONFIG_PATH: path.join(data, "missing-openclaw.json"),
    VE_RUNTIME_HOST: "127.0.0.1",
    VE_RUNTIME_PORT: String(port),
    VE_REVIEW_PORT: "0",
    VE_REVIEW_ORIGIN: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let logs = "";
function watchRuntime(child) {
  child.stdout.on("data", (chunk) => (logs += chunk));
  child.stderr.on("data", (chunk) => (logs += chunk));
  return new Promise(resolve => child.once("close", resolve));
}
let child = startRuntime();
let closed = watchRuntime(child);

const base = "http://127.0.0.1:" + port;
async function waitForRuntime() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      const response = await fetch(base + "/api/gateway/status", { signal: AbortSignal.timeout(1500) });
      if (response.ok) return;
    } catch { /* 시작 대기 중 */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail("런타임 시작 실패: " + logs.slice(-2000));
}

try {
  await waitForRuntime();

  const root = await fetch(base);
  assert.equal(root.status, 200);
  for (const endpoint of ["goals", "asset-pipeline", "handoffs", "subscription-allocation", "backup/export", "backup/import"]) {
    for (const method of ["GET", "POST"]) {
      const response = await fetch(base + "/api/" + endpoint + "?project=test", {
        method, headers: { "x-forwarded-for": "192.0.2.10" },
      });
      assert.equal(response.status, 403, endpoint + " " + method);
    }
  }
  assert.match(root.headers.get("content-type") ?? "", /text\/html/);

  // 별도 프로세스가 남긴 MCP 불명 작업을 명시적 확인 전에는 해제하지 않는다.
  const recoveryTarget = path.join(data, "mcp-recovery-target"); fs.mkdirSync(recoveryTarget);
  const leaseModule = pathToFileURL(path.join(webapp, "server/workspace-lease.mjs")).href;
  const orphan = spawnSync(process.execPath, ["--input-type=module", "-e",
    'const {acquireWorkspaceLease}=await import(process.argv[1]);const lease=acquireWorkspaceLease(process.argv[2],{type:"manual-mcp",dataRoot:process.argv[3]});lease.externalPending({server:"TEST_ONLY",tool:"mock_write"});',
    leaseModule, recoveryTarget, data], { windowsHide: true, encoding: "utf8", timeout: 5000 });
  assert.equal(orphan.status, 0, "MCP 복구 테스트 기록 생성");
  const recovery = (await (await fetch(`${base}/api/mcp`)).json()).recovery;
  assert.equal(recovery.length, 1); assert.equal(recovery[0].ownerAlive, false); assert.equal(recovery[0].canRecover, true);
  const recoverRequest = body => fetch(`${base}/api/mcp/recover`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await recoverRequest({ ...recovery[0], externalStopped: false })).status, 500);
  assert.equal((await recoverRequest({ ...recovery[0], token: "stale", externalStopped: true })).status, 500);
  assert.equal((await recoverRequest({ ...recovery[0], externalStopped: true })).status, 200);
  assert.equal((await (await fetch(`${base}/api/mcp`)).json()).recovery.length, 0);

  const gateway = await (await fetch(`${base}/api/gateway/status`)).json();
  assert.equal(gateway.ok, true);
  assert.equal(typeof gateway.connected, "boolean");

  const agents = await (await fetch(`${base}/api/gateway/agents`)).json();
  assert.equal(agents.ok, true);
  assert.ok(Array.isArray(agents.agents));

  const projects = await fetch(`${base}/api/projects`);
  assert.equal(projects.status, 200);
  const createdResponse = await fetch(`${base}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "백업 smoke 프로젝트" }),
  });
  assert.equal(createdResponse.status, 200);
  const created = await createdResponse.json();
  assert.equal(created.ok, true);

  const goalProject = created.project?.id || created.id;
  assert.ok(goalProject, "생성된 프로젝트 ID");
  const playtestsUrl = base + "/api/playtests?" + new URLSearchParams({ project: goalProject });
  assert.deepEqual((await (await fetch(playtestsUrl)).json()).sessions, []);
  const playtest = process.env.VE_PLAYTEST_PROOF_FILE
    ? JSON.parse(fs.readFileSync(process.env.VE_PLAYTEST_PROOF_FILE, "utf8"))
    : {
      schema: 1, game: "emberkeeper", sessionId: "a".repeat(32), buildGuid: "b".repeat(32),
      capture: "automated", endedBy: "export", durationMs: 2500, truncated: false,
      events: [
        { kind: "start", atMs: 0, room: 1, value: "", afterDefeat: false },
        { kind: "first_ember", atMs: 1100, room: 1, value: "", afterDefeat: false },
        { kind: "stop", atMs: 2500, room: 0, value: "", afterDefeat: false },
      ],
    };
  const importPlaytest = input => fetch(playtestsUrl, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  const originalImport = await importPlaytest(playtest);
  assert.equal(originalImport.status, 201, await originalImport.clone().text());
  assert.equal((await (await importPlaytest(playtest)).json()).duplicate, true);
  assert.equal((await importPlaytest({ ...playtest, endedBy: "quit" })).status, 409);
  assert.equal((await importPlaytest({ ...playtest, durationMs: -1 })).status, 400);
  assert.equal((await importPlaytest({ ...playtest, events: [playtest.events[0], playtest.events[0], playtest.events.at(-1)] })).status, 400);
  const playtestList = (await (await fetch(playtestsUrl)).json()).sessions;
  assert.equal(playtestList.length, 1);
  assert.equal(playtestList[0].capture, "automated");
  assert.equal(playtestList[0].firstEmberMs, playtest.events.find(event => event.kind === "first_ember").atMs);
  const playtestDownload = await fetch(playtestsUrl + "&id=" + playtest.sessionId + "&download=1");
  assert.match(playtestDownload.headers.get("content-disposition") ?? "", /attachment/);
  assert.deepEqual(await playtestDownload.json(), playtest);
  const feedbackFixture = {
    ...playtest, sessionId: "7".repeat(32), capture: "player", durationMs: 610_000,
    events: [playtest.events[0], { kind: "returned", atMs: 600_000, room: 2, value: "", afterDefeat: false },
      { kind: "stop", atMs: 610_000, room: 0, value: "", afterDefeat: false }],
  };
  assert.equal((await importPlaytest(feedbackFixture)).status, 201);
  const feedbackQuery = "&feedback=1&id=" + feedbackFixture.sessionId;
  const submitFeedback = url => fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "67676767-6767-4767-8676-676767676767", observer: "자동 회귀용 별칭", category: "pacing",
      eventIndex: 1, note: "시험용 관찰입니다." }),
  });
  assert.equal((await submitFeedback(playtestsUrl + "&feedback=1&id=" + playtest.sessionId)).status, 409);
  const postedFeedback = await submitFeedback(playtestsUrl + feedbackQuery);
  assert.equal(postedFeedback.status, 201);
  const savedFeedback = (await postedFeedback.json()).feedback;
  const teamReport = await fetch(playtestsUrl + "&download=team&build=" + playtest.buildGuid);
  assert.match(await teamReport.text(), /8~12분 1건/);
  const kitParams = new URLSearchParams({ project: goalProject, path: "data/floodgate.json" });
  const readData = async () => {
    const response = await fetch(base + "/api/kit/data-file?" + kitParams);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const saveData = (original, value, resolution = {}) => fetch(base + "/api/kit/data-edit?" + kitParams, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ base: original.content, baseVersion: original.version, content: JSON.stringify(value), ...resolution }),
  });
  assert.equal((await saveData({ content: null, version: null }, { enemy: { hp: 5, embers: 1 } })).status, 200);
  const [firstEditor, secondEditor] = await Promise.all([readData(), readData()]);
  assert.equal((await saveData(firstEditor, { enemy: { hp: 6, embers: 1 } })).status, 200);
  const mergedData = await saveData(secondEditor, { enemy: { hp: 5, embers: 2 } });
  assert.equal(mergedData.status, 200, await mergedData.clone().text());
  assert.equal((await mergedData.json()).merged, true);
  const sharedBase = await readData();
  assert.deepEqual(JSON.parse(sharedBase.content), { enemy: { hp: 6, embers: 2 } });
  assert.equal((await saveData(sharedBase, { enemy: { hp: 7, embers: 2 } })).status, 200);
  const localEight = { enemy: { hp: 8, embers: 2 } };
  const conflictResponse = await saveData(sharedBase, localEight);
  assert.equal(conflictResponse.status, 409);
  const conflict = await conflictResponse.json();
  assert.deepEqual(conflict.conflicts.map(({base, mine, saved}) => ({base, mine, saved})), [{base:"6",mine:"8",saved:"7"}]);
  const newer = await readData();
  assert.equal((await saveData(newer, { enemy: { hp: 9, embers: 3 } })).status, 200);
  const outdatedChoice = await saveData(sharedBase, localEight, { conflictVersion: conflict.currentVersion, choices: { [conflict.conflicts[0].key]: "mine" } });
  assert.equal(outdatedChoice.status, 409, "충돌에서 선택하는 동안 변경되면 다시 확인한다");
  const refreshed = await outdatedChoice.json();
  assert.equal(refreshed.conflicts[0].saved, "9");
  const resolved = await saveData(sharedBase, localEight, { conflictVersion: refreshed.currentVersion, choices: { [refreshed.conflicts[0].key]: "mine" } });
  assert.equal(resolved.status, 200);
  assert.deepEqual(JSON.parse((await readData()).content), { enemy: { hp: 8, embers: 3 } });

  // 목표 저장·승인은 AI 호출·실행과 분리된다. 설치본과 같은 번들 API를 검사한다.
  const goalUrl = `${base}/api/goals?project=${encodeURIComponent(goalProject)}`;
  const goalRequest = body => fetch(goalUrl, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const goalPlan = {
    title: "런타임 목표 저장 검증", objective: "기존 앱의 목표 저장 API를 확인한다.",
    acceptanceCriteria: ["목표가 재조회된다"], scope: ["Assets/Scripts"],
    testPlan: ["목표 API 스모크 테스트"], workdir: data,
  };
  const goalCreatedResponse = await goalRequest({ action: "create", plan: goalPlan });
  assert.equal(goalCreatedResponse.status, 200);
  const goal = (await goalCreatedResponse.json()).goal;
  assert.equal(goal.status, "draft");
  assert.equal(goal.plan.limits.maxAttempts, 10);
  const goalList = await (await fetch(goalUrl)).json();
  assert.equal(goalList.goals.length, 1);
  const compact = (await (await fetch(`${goalUrl}&summary=1`)).json()).goals[0];
  assert.equal(compact.id, goal.id);
  assert.equal(compact.plan, undefined, "상태 확인 응답에는 전체 계획을 반복 전송하지 않는다");
  const report = (await (await fetch(`${goalUrl}&id=${goal.id}&report=1`)).json()).report;
  assert.equal(report.summary.revision, goal.revision);
  assert.equal(report.summary.project, goalProject);
  assert.match(report.filename, /-report\.md$/);
  assert.match(report.markdown, /호스트 검증 증거가 없습니다/);
  assert.equal((await (await fetch(`${goalUrl}&id=${goal.id}`)).json()).goal.revision, goal.revision, "보고서 조회는 목표를 변경하거나 실행하지 않는다");
  const goalApprovedResponse = await goalRequest({ action: "approve", id: goal.id, expectedRevision: goal.revision, planHash: goal.planHash });
  assert.equal(goalApprovedResponse.status, 200);
  const goalApproved = (await goalApprovedResponse.json()).goal;
  assert.equal(goalApproved.status, "approved");
  assert.equal(goalApproved.attempts.length, 0, "승인만으로 유료 실행을 시작하지 않는다");
  const noConsent = await goalRequest({ action: "start", id: goal.id, expectedRevision: goalApproved.revision });
  assert.equal(noConsent.status, 400, "구독 사용 동의 없는 실행 차단");
  assert.match((await noConsent.json()).error, /동의/);
  const unityCheck = await goalRequest({ action: "check-unity", id: goal.id });
  assert.equal(unityCheck.status, 400, "MCP 미연결 상태를 성공으로 표시하지 않는다");
  assert.match((await unityCheck.json()).error, /MCP.*미연결/);
  const checkedGoal = (await (await fetch(`${goalUrl}&id=${goal.id}`)).json()).goal;
  assert.equal(checkedGoal.revision, goalApproved.revision, "연결 확인은 목표 상태·승인을 바꾸지 않는다");
  assert.equal((await goalRequest({ action: "update", id: goal.id, plan: goalPlan, expectedRevision: 1 })).status, 409);
  assert.equal((await goalRequest({ action: "complete", id: goal.id })).status, 400, "클라이언트가 완료를 조작하지 못한다");
  const foreignOrigin = await fetch(goalUrl, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "https://untrusted.example" },
    body: JSON.stringify({ action: "create", plan: goalPlan }),
  });
  assert.equal(foreignOrigin.status, 403, "다른 출처의 목표 변경 차단");

  const handoffUrl = `${base}/api/handoffs?project=${encodeURIComponent(goalProject)}`;
  const noLinkConsent = await fetch(handoffUrl,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"read-public-link",url:"https://chatgpt.com/s/t_0123456789abcdef0123456789abcdef"})});
  assert.equal(noLinkConsent.status,400,"동의 없는 외부 공유 링크 조회 차단");
  assert.match((await noLinkConsent.json()).error,/동의/);
  const privateLink = await fetch(handoffUrl,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"read-public-link",url:"https://127.0.0.1/share/private",consent:true})});
  assert.equal(privateLink.status,400,"공유 링크 조회로 내부 주소에 접근하지 않는다");
  assert.equal((await (await fetch(handoffUrl)).json()).records.length,0,"조회 실패는 원문을 저장하지 않는다");
  const handoffRequest = async body => {
    const response = await fetch(handoffUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json(); assert.equal(response.status, 200, result.error); return result;
  };
  const source = { title: "이전 개발 대화", format: "text", text: "목표: 실제 체력 검증\n테스트: 전부 통과했다고 보고됨\n다음: Unity에서 재검증" };
  const handoffPreview = await handoffRequest({ action: "preview", source });
  assert.equal(handoffPreview.preview.externalTransmission, false);
  const checklist = await handoffRequest({ action: "preview", source: { format: "markdown", title: "팀 작업 노트",
    text: "- [ ] 아티스트 확인\n- [x] 테스트: 고대비 화면 대조" } });
  assert.deepEqual(checklist.preview.draft.items.map(item => [item.kind, item.source.line, item.evidence]),
    [["next", 1, "unverified"], ["test_claim", 2, "unverified"]]);
  assert.equal((await (await fetch(handoffUrl)).json()).records.length, 0, "미리보기만으로 원문을 저장하지 않는다");
  let handoff = (await handoffRequest({ action: "import", source, consent: { storeOriginal: true } })).record;
  assert.equal((await handoffRequest({ action: "inspect-store-lock" })).lock.locked, false);
  const handoffLockFile = path.join(data, "workspace/projects", goalProject, "handoffs/.store.lock");
  const deadOwner = spawnSync(process.execPath, ["-e", "process.exit(0)"], { windowsHide: true, timeout: 5000 });
  assert.equal(deadOwner.status, 0);
  fs.writeFileSync(handoffLockFile, JSON.stringify({ pid: deadOwner.pid, at: Date.now() }), { flag: "wx" });
  const handoffLock = (await handoffRequest({ action: "inspect-store-lock" })).lock;
  assert.equal(handoffLock.canRecover, true);
  const noRecoveryConsent = await fetch(handoffUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "recover-store-lock", expectedHash: handoffLock.hash }) });
  assert.equal(noRecoveryConsent.status, 400); assert.equal(fs.existsSync(handoffLockFile), true);
  await handoffRequest({ action: "recover-store-lock", expectedHash: handoffLock.hash, confirmed: true });
  assert.equal((await handoffRequest({ action: "inspect-store-lock" })).lock.locked, false);
  assert.equal((await (await fetch(`${handoffUrl}&id=${handoff.id}`)).json()).record.revision, handoff.revision);
  const analysisInput = { id: handoff.id, revision: handoff.revision, provider: "codex", ranges: [{ messageId: "message-1", startLine: 1, endLine: 1 }] };
  const analysisPreview = (await handoffRequest({ action: "analysis-preview", ...analysisInput })).analysisPreview;
  assert.equal(analysisPreview.excerpts.length, 1);
  assert.ok(analysisPreview.previewHash);
  const noAnalysisConsent = await fetch(handoffUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "analyze", ...analysisInput, previewHash: analysisPreview.previewHash }) });
  assert.equal(noAnalysisConsent.status, 400, "구독·전송 동의 없이 분석을 시작하지 않는다");
  assert.equal((await (await fetch(`${handoffUrl}&id=${handoff.id}`)).json()).record.revision, handoff.revision);
  const image = { name: "모의-UI.png", base64: createCanvas(16, 12).toBuffer("image/png").toString("base64"), source: { messageId: "message-1", line: 1 }, note: "모의 이미지 메모" };
  const imagePreview = (await handoffRequest({ action: "image-preview", id: handoff.id, revision: handoff.revision, image })).imagePreview;
  assert.equal(imagePreview.width, 16); assert.equal(imagePreview.status, "unverified");
  const noImageConsent = await fetch(handoffUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "attach-image", id: handoff.id, revision: handoff.revision, image }) });
  assert.equal(noImageConsent.status, 400);
  assert.equal((await (await fetch(`${handoffUrl}&id=${handoff.id}`)).json()).record.attachments, undefined);
  handoff = (await handoffRequest({ action: "attach-image", id: handoff.id, revision: handoff.revision, image, consent: { storeOriginal: true, acknowledgePrivacy: true } })).record;
  assert.equal(handoff.attachments[0].base64, image.base64);
  const assetUrl = `${base}/api/asset-pipeline?project=${encodeURIComponent(goalProject)}`;
  const assetRequest = async body => {
    const response = await fetch(assetUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json(); assert.equal(response.status, 200, result.error); return result;
  };
  let asset = (await assetRequest({ action: "create", spec: { title: "런타임 시안 검증", kind: "ui", purpose: "테스트 HUD", brief: "모의 픽셀 검수", width: 16, height: 12, format: "png", alpha: "opaque", palette: ["#6de0a5"], commercial: false } })).record;
  const assetCanvas = createCanvas(16, 12), assetDrawing = assetCanvas.getContext("2d"); assetDrawing.fillStyle = "#6de0a5"; assetDrawing.fillRect(0, 0, 16, 12);
  asset = (await assetRequest({ action: "add-image", id: asset.id, revision: asset.revision, kind: "candidate", consent: true, origin: "ai_generated", name: "fixture.png", base64: assetCanvas.toBuffer("image/png").toString("base64"), provenance: { tool: "테스트 픽셀", licenseStatus: "unknown" } })).record;
  assert.equal(asset.candidates[0].inspection.passed, true); assert.equal(asset.approval, null);
  const unapprovedAsset = await fetch(assetUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "approve", id: asset.id, revision: asset.revision, candidateId: asset.candidates[0].id }) });
  assert.equal(unapprovedAsset.status, 400);
  asset = (await assetRequest({ action: "approve", id: asset.id, revision: asset.revision, candidateId: asset.candidates[0].id, confirmed: true, styleReviewed: true, acknowledgeLicense: true, notes: "모의 시안 검토" })).record;
  assert.equal(asset.status, "approved"); assert.equal(asset.approval.licenseStatus, "unknown");
  const assetUnity = path.join(data, "asset-unity-test");
  fs.mkdirSync(path.join(assetUnity, "Assets"), { recursive: true }); fs.mkdirSync(path.join(assetUnity, "ProjectSettings"));
  fs.writeFileSync(path.join(assetUnity, "ProjectSettings/ProjectVersion.txt"), "m_EditorVersion: 6000.3.10f1\n");
  const assetPreview = (await assetRequest({ action: "unity-preview", id: asset.id, revision: asset.revision, workdir: assetUnity })).preview;
  const assetNoConsent = await fetch(assetUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unity-transfer", id: asset.id, revision: asset.revision, workdir: assetUnity, previewHash: assetPreview.previewHash }) });
  assert.equal(assetNoConsent.status, 400); assert.equal(fs.readdirSync(path.join(assetUnity, "Assets")).length, 0);
  const assetTransfer = await assetRequest({ action: "unity-transfer", id: asset.id, revision: asset.revision, workdir: assetUnity, previewHash: assetPreview.previewHash, confirmed: true });
  assert.equal(assetTransfer.transfer.unityVerified, false);
  const assetSummary = (await (await fetch(assetUrl)).json()).records.find(item => item.id === asset.id);
  assert.equal(assetSummary.project, goalProject); assert.equal(assetSummary.status, "approved");
  assert.equal(assetSummary.candidates, 1); assert.ok(assetSummary.transferAt); assert.equal(assetSummary.settingsId, null);
  assert.equal(JSON.stringify(assetSummary).includes(asset.candidates[0].base64), false);
  assert.equal(fs.readFileSync(path.join(assetUnity, assetPreview.imagePath)).toString("base64"), asset.candidates[0].base64);
  let comfyPosts = 0, comfyWorkflow, comfyClient;
  comfyMock = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://local"); res.setHeader("Content-Type", "application/json");
    if (url.pathname.startsWith("/object_info/")) {
      const name = url.pathname.split("/").at(-1);
      const required = name === "CheckpointLoaderSimple" ? { ckpt_name: [["test.safetensors"]] } : name === "KSampler" ? { sampler_name: [["euler"]], scheduler: [["normal"]] } : {};
      return res.end(JSON.stringify({ [name]: { input: { required } } }));
    }
    if (url.pathname === "/prompt") {
      comfyPosts++; let raw = ""; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw); comfyWorkflow = body.prompt; comfyClient = body.client_id;
      return res.end(JSON.stringify({ prompt_id: comfyClient, node_errors: {} }));
    }
    if (url.pathname.startsWith("/history/")) return res.end(JSON.stringify({ [comfyClient]: {
      prompt: [0, comfyClient, comfyWorkflow, {}, ["7"]], status: { completed: true, status_str: "success" },
      outputs: { "7": { images: [{ filename: `${comfyClient}_00001_.png`, subfolder: "VisionEngine", type: "output" }] } } } }));
    if (url.pathname === "/view") {
      const image = createCanvas(64, 64); image.getContext("2d").fillRect(0, 0, 64, 64); return res.end(image.toBuffer("image/png"));
    }
    res.writeHead(404); res.end("{}");
  });
  await new Promise(resolve => comfyMock.listen(0, "127.0.0.1", resolve));
  const comfyPort = comfyMock.address().port;
  asset = (await (await fetch(assetUrl + "&id=" + asset.id)).json()).record;
  const originalCandidate = asset.candidates[0];
  const submitRetouch = async (name, color) => {
    const canvas = createCanvas(16, 12), ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 16, 12);
    asset = (await assetRequest({ action: "add-retouch", id: asset.id, revision: asset.revision, kind: "candidate", consent: true,
      parentId: originalCandidate.id, artist: "로컬 실증 작성자", origin: "human_made", notes: "밝은 바닥에서 예고선 대비 조정", name, base64: canvas.toBuffer("image/png").toString("base64"),
      provenance: { tool: "테스트 래스터 편집", source: name, licenseStatus: "user_confirmed", licenseNotes: "이 검증용 파일은 로컬에서 생성" } })).record;
    return asset.candidates.at(-1).id;
  };
  const firstRetouch = await submitRetouch("저대비-수정.png", "#b5ccbb");
  assert.equal(asset.approval.candidateId, originalCandidate.id);
  asset = (await assetRequest({ action: "reject-retouch", id: asset.id, revision: asset.revision, candidateId: firstRetouch, notes: "예고선이 밝은 바닥에 묻힘" })).record;
  await assert.rejects(assetRequest({ action: "approve", id: asset.id, revision: asset.revision, candidateId: firstRetouch,
    confirmed: true, styleReviewed: true, acknowledgeLicense: true, notes: "반려본 재승인 시도" }), /반려/);
  const secondRetouch = await submitRetouch("고대비-수정.png", "#672927");
  asset = (await assetRequest({ action: "approve", id: asset.id, revision: asset.revision, candidateId: secondRetouch,
    confirmed: true, styleReviewed: true, acknowledgeLicense: true, notes: "대비가 높아 예고가 잘 보임" })).record;
  assert.equal(asset.approval.licenseStatus, "unknown", "수정본 권리 확인으로 기준본의 미확인 상태를 덮지 않는다");
  const approvedSummary = async () => (await (await fetch(assetUrl)).json()).records.find(item => item.id === asset.id).approvedImage;
  const beforeRestore = await approvedSummary();
  assert.equal(beforeRestore.id, secondRetouch);
  assert.equal(beforeRestore.lineage, "ai");
  assert.equal(beforeRestore.aiSourceVersion, 1);
  asset = (await assetRequest({ action: "restore-version", id: asset.id, revision: asset.revision, candidateId: originalCandidate.id,
    confirmed: true, styleReviewed: true, acknowledgeLicense: true, notes: "이전 승인본 복원 확인" })).record;
  assert.equal((await approvedSummary()).id, originalCandidate.id);
  const replay = await (await fetch(assetUrl + "&id=" + asset.id)).json();
  assert.equal(replay.record.approval.candidateId, originalCandidate.id);
  assert.ok(replay.record.candidates.filter(item => item.retouch?.parentId === originalCandidate.id).length === 2);
  assert.ok(replay.record.history.some(event => event.action === "retouch_rejected" && event.candidateId === firstRetouch));
  assert.ok(replay.record.history.some(event => event.action === "approved" && event.candidateId === secondRetouch));
  assert.ok(replay.record.history.some(event => event.restored && event.candidateId === originalCandidate.id));
  // 1×1 RGB PSD: 파일 헤더, 빈 메타데이터 섹션, 원시 복합 이미지.
  const psd = Buffer.alloc(43);
  psd.write("8BPS"); psd.writeUInt16BE(1, 4); psd.writeUInt16BE(3, 12);
  psd.writeUInt32BE(1, 14); psd.writeUInt32BE(1, 18); psd.writeUInt16BE(8, 22); psd.writeUInt16BE(3, 24);
  psd.set([112, 35, 27], 40);
  const sourceInput = { action: "attach-source", id: asset.id, revision: asset.revision, candidateId: secondRetouch,
    consent: true, name: "공격예고 레이어.psd", base64: psd.toString("base64") };
  await assert.rejects(assetRequest({ ...sourceInput, candidateId: originalCandidate.id }), /리터치본/);
  await assert.rejects(assetRequest({ ...sourceInput, consent: false }), /동의/);
  await assert.rejects(assetRequest({ ...sourceInput, base64: Buffer.alloc(43).toString("base64") }), /헤더/);
  asset = (await assetRequest(sourceInput)).record;
  assert.deepEqual(Object.keys(asset.editableSources[0]).sort(), ["addedAt", "bytes", "candidateId", "name", "psd", "sha256"]);
  assert.deepEqual(asset.editableSources[0].psd, { state: "parsed", width: 1, height: 1, count: 0, groups: 0, layers: [] });
  assert.equal(asset.editableSources[0].bytes, psd.length);
  const assetSourceQuery = "&id=" + asset.id + "&source=" + secondRetouch;
  const downloadSource = async url => {
    const response = await fetch(url + assetSourceQuery);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-disposition"), /^attachment; filename\*=UTF-8''/);
    assert.equal(response.headers.get("content-type"), "application/octet-stream");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), psd);
  };
  await downloadSource(assetUrl);
  assert.equal((await assetRequest({ ...sourceInput, revision: asset.revision })).duplicate, true);
  const differentPsd = Buffer.from(psd);
  differentPsd[42] = 55;
  await assert.rejects(assetRequest({ ...sourceInput, revision: asset.revision, base64: differentPsd.toString("base64") }), /이미 편집 원본/);
  await assert.rejects(assetRequest(sourceInput), /버전이 변경/);
  const evidenceCandidate = asset.candidates.find(item => item.id === secondRetouch);
  const frameBase64 = { A: originalCandidate.base64, B: evidenceCandidate.base64, restored: originalCandidate.base64 };
  const hash = base64 => createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");
  const build = (name, image, marker) => ({
    Variant: name, InputSHA256: image.raster.sha256, AssetGUID: marker.repeat(32), BuildGUID: marker.repeat(32),
    PlayerDataSHA256: marker.repeat(64), Unity: "6000.3.10f1",
  });
  const run = (name, image) => ({
    variant: name, assetId: asset.id, inputSha256: image.raster.sha256, unityVersion: "6000.3.10f1", screenshotSha256: hash(image.base64),
  });
  const buildReport = { assetId: asset.id, sourceRevision: asset.revision, builds: {
    A: build("A", originalCandidate, "a"), B: build("B", evidenceCandidate, "b"),
  }, runs: {
    "Run-A": run("A", originalCandidate), "Run-B": run("B", evidenceCandidate), "Run-Restore-A": run("A", originalCandidate),
  } };
  const evidenceInput = { action: "add-build-evidence", id: asset.id, revision: asset.revision, consent: true,
    sceneLabel: "보스 <압력파> & 고대비",
    candidateIds: { A: originalCandidate.id, B: secondRetouch }, report: buildReport, frames: frameBase64 };
  await assert.rejects(assetRequest({ ...evidenceInput, candidateIds: { A: firstRetouch, B: secondRetouch } }), /기준본/);
  await assert.rejects(assetRequest({ ...evidenceInput, frames: { ...frameBase64, B: frameBase64.A } }), /SHA-256/);
  await assert.rejects(assetRequest({ ...evidenceInput, frames: { ...frameBase64, restored: frameBase64.B } }), /재실행 캡처/);
  asset = (await assetRequest(evidenceInput)).record;
  assert.equal(asset.buildEvidence.length, 1);
  assert.equal(asset.buildEvidence[0].frames, undefined, "목록 응답은 캡처 바이트를 노출하지 않는다");
  assert.equal((await assetRequest({ ...evidenceInput, revision: asset.revision })).duplicate, true);
  await assert.rejects(assetRequest(evidenceInput), /버전이 변경/);
  const evidencePath = "&id=" + asset.id + "&build=" + asset.buildEvidence[0].id;
  const checkBuildEvidence = async url => {
    const report = await (await fetch(url + evidencePath + "&view=report")).json();
    assert.deepEqual(report, buildReport);
    for (const kind of ["A", "B"]) {
      const frame = await fetch(url + evidencePath + "&view=" + kind);
      assert.equal(frame.status, 200);
      assert.equal(frame.headers.get("content-type"), "image/png");
      assert.equal(Buffer.from(await frame.arrayBuffer()).toString("base64"), frameBase64[kind]);
    }
  };
  const frameReviewInput = { action: "add-frame-review", id: asset.id, revision: asset.revision, evidenceId: asset.buildEvidence[0].id,
    variant: "B", frameHash: buildReport.runs["Run-B"].screenshotSha256, x: .72, y: .37,
    author: "검토자 A", notes: "예고선의 대비를 이 자리에서 비교", requestId: "99a5c71e-6400-472d-9be1-f9c79d24c0de" };
  await assert.rejects(assetRequest({ ...frameReviewInput, frameHash: "0".repeat(64) }), /캡처/);
  await assert.rejects(assetRequest({ ...frameReviewInput, x: 1.1 }), /위치/);
  const secondComment = { ...frameReviewInput, author: "검토자 B", notes: "회수 표시의 배경을 확인",
    requestId: "b162dd90-e4bc-4e04-b208-fd29de29e275" };
  await Promise.all([assetRequest(frameReviewInput), assetRequest(secondComment)]);
  const freshReviews = async url => {
    const response = await fetch(url + evidencePath + "&view=reviews");
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).reviews;
  };
  const reviews = await freshReviews(assetUrl);
  assert.equal(reviews.length, 2);
  const ownReview = reviews.find(item => item.author === "검토자 A");
  assert.equal(ownReview.frameHash, frameReviewInput.frameHash);
  assert.equal(ownReview.buildGuid, buildReport.builds.B.BuildGUID);
  assert.deepEqual([ownReview.x, ownReview.y], [.72, .37]);
  assert.equal((await assetRequest(frameReviewInput)).duplicate, true);
  await assert.rejects(assetRequest({ ...frameReviewInput, notes: "같은 ID의 다른 내용" }), /같은 요청/);
  const resolution = { action: "resolve-frame-review", id: asset.id, reviewId: ownReview.id,
    evidenceId: ownReview.evidenceId, author: "검토자 B", notes: "대조 화면에 반영됨을 확인" };
  await assert.rejects(assetRequest({ ...resolution, followUpEvidenceId: ownReview.evidenceId }), /이후에 등록/);
  const recentAsset = (await (await fetch(assetUrl + "&id=" + asset.id)).json()).record;
  const followUp = { ...buildReport, builds: {
    A: { ...buildReport.builds.A, BuildGUID: "c".repeat(32), PlayerDataSHA256: "c".repeat(64) },
    B: { ...buildReport.builds.B, BuildGUID: "d".repeat(32), PlayerDataSHA256: "d".repeat(64) },
  } };
  asset = (await assetRequest({ ...evidenceInput, revision: recentAsset.revision, report: followUp })).record;
  const withFollowUp = { ...resolution, followUpEvidenceId: asset.buildEvidence[1].id };
  asset = (await assetRequest(withFollowUp)).record;
  assert.equal(asset.frameReviews.find(item => item.id === ownReview.id).resolution.followUpEvidenceId, withFollowUp.followUpEvidenceId);
  assert.equal((await assetRequest(withFollowUp)).duplicate, true);
  await assert.rejects(assetRequest({ ...withFollowUp, notes: "처리 결과 다시 덮어쓰기" }), /이미 처리/);
  const packetResponse = await fetch(assetUrl + evidencePath + "&view=review-packet");
  assert.equal(packetResponse.status, 200);
  assert.match(packetResponse.headers.get("content-disposition"), /attachment.*\.html/);
  assert.match(packetResponse.headers.get("content-security-policy"), /connect-src 'none'/);
  const packetHtml = await packetResponse.text();
  assert.ok(packetHtml.includes("<h1>A/B 프레임 검토 · 보스 &lt;압력파&gt; &amp; 고대비</h1>"));
  assert.match(packetHtml, /globalThis\.crypto\.getRandomValues/, "오프라인 검토 파일은 번들 서버의 Node 암호 모듈을 참조하지 않는다");
  const { kind, schema, evidenceId, packetKey } = JSON.parse(packetHtml.match(/id="packet">([^<]+)<\/script>/)[1]);
  assert.ok(packetHtml.includes(frameBase64.A) && packetHtml.includes(frameBase64.B));
  assert.ok(!packetHtml.includes(withFollowUp.notes));
  const reply = { kind, schema, evidenceId, packetKey, items: [
    { variant: "A", x: .18, y: .75, frameHash: buildReport.runs["Run-A"].screenshotSha256,
      requestId: "62991cba-5429-449f-bcd2-02ab6d09c485", author: "파일 답장 A", notes: "기준 캡처의 발광 확인" },
    { variant: "B", x: .48, y: .23, frameHash: buildReport.runs["Run-B"].screenshotSha256,
      requestId: "6ab83349-992c-417d-a37a-7ac708f655b4", author: "파일 답장 B", notes: "리터치 캡처의 윤곽 확인" },
  ] };
  const previewInput = { action: "preview-frame-reply", id: asset.id, evidenceId, reply };
  const manageInvite = async (command, inviteId, point, permission) => {
    const res = await fetch(assetUrl + evidencePath, { method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({action:"frame-invites", command, inviteId, point, permission, label:"검토자", confirmed:true}) });
    assert.equal(res.status, 200);
    return res.json();
  };
  const {link} = await manageInvite("create");
  const reviewUrl = new URL(link.url);
  assert.equal(reviewUrl.hostname, "127.0.0.1");
  assert.notEqual(reviewUrl.origin, base);
  const focus = () => fetch(reviewUrl.origin + "/focus", {method:"POST",
    headers:{origin:reviewUrl.origin, authorization:"Bearer " + reviewUrl.hash.slice(1)}});
  const guestPoint = point => fetch(reviewUrl.origin + "/point", {method:"POST",
    headers:{origin:reviewUrl.origin, authorization:"Bearer " + reviewUrl.hash.slice(1)},body:JSON.stringify(point)});
  assert.equal((await guestPoint({variant:"A",x:-1,y:0})).status,403);
  assert.equal((await guestPoint({variant:"A",x:0,y:1})).status,200);
  const watching = await manageInvite("guest-point",link.inviteId);
  assert.equal(watching.point.variant,"A");
  assert.equal(watching.point.x,0);
  assert.equal(watching.point.y,1);
  assert.equal((await guestPoint(null)).status,200);
  assert.equal((await manageInvite("guest-point",link.inviteId)).point,null);
  await manageInvite("focus",link.inviteId,{variant:"B",x:.2,y:.8,notes:"비공개"});
  const {remaining,...sharedPoint} = await (await focus()).json();
  assert.deepEqual(sharedPoint,{variant:"B",x:.2,y:.8});
  assert.ok(remaining > 0 && remaining <= 30000);
  await manageInvite("clear-focus",link.inviteId);
  assert.equal(await (await focus()).json(),null);
  const sendReply = payload => fetch(reviewUrl.origin + "/reply", {method:"POST",
    headers:{origin:reviewUrl.origin, authorization:"Bearer " + reviewUrl.hash.slice(1)}, body:JSON.stringify(payload)});
  assert.equal((await sendReply({...reply, evidenceId:"other"})).status, 403);
  assert.equal((await sendReply(reply)).status, 200);
  assert.equal((await sendReply(reply)).status, 200);
  const revoked = await manageInvite("revoke", link.inviteId);
  assert.equal((await focus()).status,403);
  assert.equal((await guestPoint({variant:"A",x:0,y:1})).status,403);
  assert.equal(revoked.invites.length, 1);
  assert.deepEqual(revoked.invites[0].reply, reply);
  assert.equal((await sendReply(reply)).status, 403);
  assert.equal((await manageInvite("remove", link.inviteId)).invites.length, 0);
  const view = (await manageInvite("create",undefined,undefined,"view")).link;
  reviewUrl.hash = new URL(view.url).hash;
  assert.equal((await sendReply(reply)).status,403);
  assert.equal((await guestPoint({variant:"B",x:.5,y:.5})).status,403);
  assert.equal((await focus()).status,200);
  const removedView = await manageInvite("remove",view.inviteId);
  const removedEntry = removedView.history.find(row=>row.inviteId===view.inviteId);
  assert.equal(removedEntry.permission,"view");
  assert.ok(removedEntry.revokedAt >= removedEntry.createdAt && !removedEntry.active);
  assert.ok(!JSON.stringify(removedView.history).includes(reviewUrl.hash.slice(1)));
  const pendingReply = {...reply,items:[{...reply.items[0],requestId:crypto.randomUUID(),notes:"미반영 의견"}]};
  for (const payload of [reply,pendingReply]) {
    reviewUrl.hash = new URL((await manageInvite("create")).link.url).hash;
    assert.equal((await sendReply(payload)).status, 200);
  }
  const beforeReply = await freshReviews(assetUrl);
  await assert.rejects(assetRequest({ ...previewInput, evidenceId: asset.buildEvidence[1].id }), /답장 JSON/);
  await assert.rejects(assetRequest({ ...previewInput, reply: { ...reply, items: [reply.items[0], { ...reply.items[1], x: 2 }] } }), /위치/);
  const packetPreview = (await assetRequest(previewInput)).preview;
  assert.deepEqual(await freshReviews(assetUrl), beforeReply, "답장 미리보기는 주석을 저장하지 않는다");
  const incoming = { ...previewInput, action: "import-frame-reply", previewKey: packetPreview.previewKey, acceptedBy: "제작 담당자" };
  await assert.rejects(assetRequest({ ...incoming, reply: { ...reply, items: [reply.items[0], { ...reply.items[1], notes: "검토 후 바뀐 답장" }] } }), /같은 답장/);
  assert.deepEqual(await freshReviews(assetUrl), beforeReply, "답장 일부만 저장되지 않는다");
  const approvalBeforeReply = asset.approval;
  asset = (await assetRequest(incoming)).record;
  assert.deepEqual(asset.approval, approvalBeforeReply);
  assert.equal(asset.frameReviews.length, beforeReply.length + 2);
  assert.equal(asset.frameReviews.at(-1).replySource.acceptedBy, incoming.acceptedBy);
  assert.equal((await assetRequest(incoming)).duplicate, true);
  const finalReviews = asset.frameReviews;
  await checkBuildEvidence(assetUrl);

  const restoredPreview = (await assetRequest({ action: "unity-preview", id: asset.id, revision: asset.revision, workdir: assetUnity })).preview;
  assert.equal(restoredPreview.existing, true, "기존에 가져온 버전을 복원해도 동일한 Unity 파일을 재사용한다");

  let comfyAsset = (await assetRequest({ action: "create", spec: { title: "모의 ComfyUI", kind: "ui", purpose: "테스트", brief: "모의 생성", width: 64, height: 64, format: "png", alpha: "opaque", palette: [], commercial: false } })).record;
  const comfySettings = { port: comfyPort, model: "test.safetensors", prompt: "test", negative: "", seed: 1, steps: 10, cfg: 7, sampler: "euler", scheduler: "normal" };
  assert.deepEqual((await assetRequest({ action: "comfy-check", port: comfyPort })).catalog.models, ["test.safetensors"]);
  const comfyPreview = (await assetRequest({ action: "comfy-preview", id: comfyAsset.id, revision: comfyAsset.revision, ...comfySettings })).preview;
  const unconfirmedGeneration = await fetch(assetUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "comfy-start", id: comfyAsset.id, revision: comfyAsset.revision, ...comfySettings, previewHash: comfyPreview.previewHash }) });
  assert.equal(unconfirmedGeneration.status, 400); assert.equal(comfyPosts, 0);
  comfyAsset = (await assetRequest({ action: "comfy-start", id: comfyAsset.id, revision: comfyAsset.revision, ...comfySettings, previewHash: comfyPreview.previewHash, confirmed: true })).record;
  assert.equal(comfyAsset.generation.status, "queued");
  comfyAsset = (await assetRequest({ action: "comfy-collect", id: comfyAsset.id, revision: comfyAsset.revision })).record;
  assert.equal(comfyAsset.generation.status, "collected"); assert.equal(comfyAsset.approval, null); assert.equal(comfyAsset.candidates[0].inspection.passed, true); assert.equal(comfyPosts, 1);
  const handoffReview = (await handoffRequest({ action: "review", id: handoff.id })).review;
  const approvedHandoff = (await handoffRequest({ action: "approve", id: handoff.id, revision: handoff.revision,
    approval: { canonHash: handoffReview.canonHash, reviewedCanon: true, itemIds: handoff.items.map(item => item.id) } })).record;
  const secondMeetingHandoff = (await handoffRequest({ action: "import",
    source: { title: "수문 리터치 인계", format: "text", text: "결정: 수문 경고는 방향 화살표 유지\n제안: UI에 숨겨도 될 초안" },
    consent: { storeOriginal: true } })).record;
  const reviewSecond = (await handoffRequest({ action: "review", id: secondMeetingHandoff.id })).review;
  const approvedSecondMeeting = (await handoffRequest({ action: "approve", id: secondMeetingHandoff.id, revision: secondMeetingHandoff.revision,
    approval: { canonHash: reviewSecond.canonHash, reviewedCanon: true, itemIds: [secondMeetingHandoff.items[0].id] } })).record;
  const meetingRefs = [approvedHandoff, approvedSecondMeeting].map(({ id, revision }) => ({ id, revision }));
  const meetingUrl = reference => handoffUrl + "&meeting=" + reference.id + "&revision=" + reference.revision;
  const meetingResponse = await fetch(meetingUrl(meetingRefs[1]));
  assert.equal(meetingResponse.status, 200);
  const meetingBlocks = (await meetingResponse.json()).blocks;
  assert.equal(meetingBlocks.length, 1);
  assert.equal(meetingBlocks[0].required, true);
  assert.match(meetingBlocks[0].text, /방향 화살표/);
  assert.match(meetingBlocks[0].label, /message-1 줄 1/);
  assert.doesNotMatch(JSON.stringify(meetingBlocks), /숨겨도 될 초안|originalBase64/);
  assert.equal((await fetch(meetingUrl({ ...meetingRefs[1], revision: meetingRefs[1].revision - 1 }))).status, 400);
  const snapshotResponse = await fetch(base + "/api/obsidian/context", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project: goalProject, action: "policy", policy: { budgetTokens: 800, meetingHandoffs: meetingRefs } }),
  });
  assert.equal(snapshotResponse.status, 200, await snapshotResponse.clone().text());
  const snapshot = await snapshotResponse.json();
  assert.deepEqual(snapshot.policy.meetingHandoffs, meetingRefs);
  assert.ok(snapshot.notePath.startsWith(testVault + path.sep));
  const noteText = fs.readFileSync(snapshot.notePath, "utf8");
  assert.ok(meetingRefs.every(ref => noteText.includes(ref.id)), "볼트 체크포인트에서 두 승인 출처를 확인");
  assert.doesNotMatch(noteText, /숨겨도 될 초안/);
  assert.equal(approvedHandoff.status, "approved");
  assert.equal(approvedHandoff.items[1].evidence, "unverified");
  assert.equal((await (await fetch(goalUrl)).json()).goals.length, 1, "가져오기·승인만으로 목표 실행을 만들지 않는다");
  const seed = (await handoffRequest({ action: "goal-draft", id: handoff.id, revision: approvedHandoff.revision })).seed;
  assert.equal((await (await fetch(goalUrl)).json()).goals.length, 1, "전환 미리보기만으로 목표를 저장하지 않는다");
  fs.mkdirSync(path.join(data, "Assets"), { recursive: true });
  fs.writeFileSync(path.join(data, "Assets/Health.cs"), "public int health = 100;");
  const convertedResponse = await goalRequest({ action: "create", plan: { ...goalPlan, ...seed, acceptanceCriteria: ["체력 0 이상"], scope: ["Assets/Health.cs"] } });
  assert.equal(convertedResponse.status, 200);
  const converted = (await convertedResponse.json()).goal;
  assert.equal(converted.status, "draft"); assert.equal(converted.approval, null);
  const comparisonResponse = await goalRequest({ action: "compare-handoff", id: converted.id, checks: [{ itemId: handoff.items[1].id, path: "Assets/Health.cs", excerpt: "health = 100" }] });
  assert.equal(comparisonResponse.status, 200);
  const comparison = (await comparisonResponse.json()).comparison;
  assert.equal(comparison.facts[0].excerptMatches, true); assert.equal(comparison.facts[0].claimStatus, "unverified");

  fs.writeFileSync(path.join(data, "workspace/projects", goalProject, "context-policy.json"), JSON.stringify({ budgetTokens: 2400, meetingHandoffs: meetingRefs }));
  const contextResponse = await goalRequest({ action: "context-preview", id: converted.id });
  assert.equal(contextResponse.status, 200);
  const goalContext = (await contextResponse.json()).context;
  assert.ok(goalContext.packetTokens <= goalContext.budgetTokens);
  assert.ok(goalContext.text.includes(approvedHandoff.source.originalHash));
  assert.equal(fs.existsSync(goalContext.notePath), false, "컨텍스트 미리보기는 노트를 쓰지 않는다");
  assert.equal((await goalRequest({ action: "context-export", id: converted.id, previewHash: goalContext.previewHash })).status, 400);
  assert.equal((await goalRequest({ action: "context-export", id: converted.id, previewHash: goalContext.previewHash, consent: true })).status, 200);
  assert.ok(fs.readFileSync(goalContext.notePath, "utf8").includes("미검증"));
  assert.ok(goalContext.notePath.startsWith(testVault + path.sep), "실제 사용자의 볼트에 쓰지 않는다");

  fs.writeFileSync(path.join(data, "workspace/projects", goalProject, "context-policy.json"), JSON.stringify({ budgetTokens: 800, meetingHandoffs: meetingRefs }));
  const backupStatus = await (await fetch(`${base}/api/backup/status`)).json();
  assert.equal(backupStatus.ok, true);
  assert.equal(backupStatus.projects, 1);
  const gamesUrl = `${base}/api/game-skills?project=${encodeURIComponent(asset.project)}`;
  const skillRows = async url => {
    const response = await fetch(url);
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).rows;
  };
  const attachSkill = (skillId, evidenceId) => fetch(gamesUrl, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ skillId, evidenceId }) });
  const skillId = "vfx-frame-review";
  const skillEvidenceId = `frames-${asset.buildEvidence[0].id}`;
  const skill = (await skillRows(gamesUrl)).find(row => row.id === skillId);
  assert.equal(skill.proofs.length, 0);
  assert.ok(skill.sourcesAvailable.some(source => source.id === skillEvidenceId));
  assert.equal((await attachSkill("blender-export", skillEvidenceId)).status, 400);
  assert.equal((await attachSkill("windows-worker-build", skillEvidenceId)).status, 404);
  const savedSkill = await attachSkill(skillId, skillEvidenceId);
  assert.equal(savedSkill.status, 200, await savedSkill.clone().text());
  assert.equal((await savedSkill.json()).duplicate, false);
  const frameProof = (await skillRows(gamesUrl)).find(row => row.id === skillId).proofs[0];
  assert.ok(frameProof.source.label.includes(evidenceInput.sceneLabel));
  assert.ok(frameProof.source.frameContext.includes(`시험 기준 대장 r${buildReport.sourceRevision} · 현재 대장 r${asset.revision}`));
  for (const [view, run] of [["A", "Run-A"], ["B", "Run-B"], ["restored", "Run-Restore-A"]]) {
    const capture = await fetch(base + "/api/asset-pipeline?" + new URLSearchParams({
      project: asset.project, id: frameProof.source.assetId, build: frameProof.source.reference, view }));
    assert.equal(capture.status, 200);
    assert.equal(createHash("sha256").update(Buffer.from(await capture.arrayBuffer())).digest("hex"), buildReport.runs[run].screenshotSha256);
  }
  assert.equal((await (await attachSkill(skillId, skillEvidenceId)).json()).duplicate, true);
  const brief = await fetch(gamesUrl + "&brief=" + skillId);
  assert.equal(brief.status, 200);
  assert.match(brief.headers.get("content-disposition"), /attachment.*\.md/);
  const skillBrief = await brief.text();
  assert.ok(skillBrief.includes(asset.buildEvidence[0].report.runs["Run-A"].screenshotSha256));
  assert.ok(skillBrief.includes(frameProof.source.frameContext));

  const masterGddUrl = `${base}/api/gdd?project=${encodeURIComponent(asset.project)}`;
  const gddState = async (url = masterGddUrl) => {
    const response = await fetch(url);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const editGdd = (markdown, snapshot) => fetch(masterGddUrl, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ markdown, ...snapshot }) });
  const initialGdd = "# 개발 샌드박스\n\n## 전투\n체력 5\n\n## 아트\n표준 예고\n";
  assert.equal((await editGdd(initialGdd, { expectedRevision: (await gddState()).revision })).status, 200);
  const teamA = initialGdd.replace("체력 5", "체력 6");
  const teamB = initialGdd.replace("표준 예고", "고대비 검토");
  assert.equal((await editGdd(teamA, { base: initialGdd })).status, 200);
  const combined = await (await editGdd(teamB, { base: initialGdd })).json();
  assert.equal(combined.markdown, teamA.replace("표준 예고", "고대비 검토"));
  const draftGdd = initialGdd.replace("체력 5", "체력 7");
  const conflictGdd = await editGdd(draftGdd, { base: initialGdd });
  assert.equal(conflictGdd.status, 409);
  const gddConflict = await conflictGdd.json();
  assert.equal(gddConflict.conflicts[0].key, "section:전투");
  const changedGdd = combined.markdown.replace("체력 6", "체력 8");
  assert.equal((await editGdd(changedGdd, { base: combined.markdown })).status, 200);
  assert.equal((await editGdd(draftGdd, { base: initialGdd, resolution: { revision: gddConflict.revision, choices: { "section:전투": "mine" } } })).status, 409);
  assert.equal((await gddState()).markdown, changedGdd);

  const backupResponse = await fetch(`${base}/api/backup/export`);
  assert.equal(backupResponse.status, 200);
  assert.match(backupResponse.headers.get("content-type") ?? "", /vision-engine\.backup/);
  const restoredResponse = await fetch(`${base}/api/backup/import`, {
    method: "POST",
    headers: { "Content-Type": "application/vnd.vision-engine.backup" },
    body: await backupResponse.arrayBuffer(),
  });
  assert.equal(restoredResponse.status, 200, await restoredResponse.clone().text());
  const restored = await restoredResponse.json();
  assert.equal(restored.ok, true);
  assert.equal(restored.imported.length, 1);
  assert.equal(restored.imported[0].copied, true);
  const restoredGoalsResponse = await fetch(`${base}/api/goals?project=${encodeURIComponent(restored.imported[0].id)}`);
  assert.equal(restoredGoalsResponse.status, 200);
  const restoredGoal = (await restoredGoalsResponse.json()).goals[0];
  assert.equal(restoredGoal.project, restored.imported[0].id);
  assert.equal(restoredGoal.status, "draft", "복원된 목표는 이전 실행 승인을 상속하지 않는다");
  assert.equal(restoredGoal.approval, null);
  const restoredContext = await (await fetch(base + "/api/obsidian/context?project=" + encodeURIComponent(restored.imported[0].id))).json();
  assert.equal(restoredContext.policy.budgetTokens, 800);
  assert.equal(restoredContext.policy.meetingHandoffs, undefined, "복원본은 기존 승인 연결을 재사용하지 않는다");
  const restoredHandoffs = await (await fetch(`${base}/api/handoffs?project=${encodeURIComponent(restored.imported[0].id)}`)).json();
  assert.equal(restoredHandoffs.records[0].status, "draft", "대화 원문은 복원하고 승인은 해제한다");

  const restoredAssetUrl = base + "/api/asset-pipeline?project=" + encodeURIComponent(restored.imported[0].id);
  await downloadSource(restoredAssetUrl);
  await checkBuildEvidence(restoredAssetUrl);
  assert.deepEqual(await freshReviews(restoredAssetUrl), finalReviews);
  const restoredPost = async input => {
    const res = await fetch(restoredAssetUrl + evidencePath, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});
    assert.equal(res.status,200);
    return res.json();
  };
  const {invites:inbox, history:accessLog} = await restoredPost({action:"frame-invites",command:"list"});
  assert.equal(accessLog.length,4);
  assert.ok(accessLog.every(row=>!row.active));
  assert.ok(!JSON.stringify(accessLog).includes("미반영 의견"));
  assert.equal(accessLog.filter(row=>row.revokedAt).length,2);
  assert.equal(inbox.length,2);
  assert.ok(inbox.every(item => !item.expiresAt && item.restoredFrom === goalProject && item.reply.packetKey !== packetKey));
  assert.equal(inbox.filter(item => item.imported).length,1);
  const restoredReply = inbox.find(item => !item.imported).reply;
  const inboxPreview = (await restoredPost({...previewInput,reply:restoredReply})).preview;
  assert.equal(inboxPreview.reviews[0].notes,"미반영 의견");
  console.log("검토 수신함 복원: 기반영 1건, 미반영 미리보기 1건, 유효 초대 0건");
  const restoredSkill = (await skillRows(`${base}/api/game-skills?project=${encodeURIComponent(restored.imported[0].id)}`)).find(row => row.id === skillId);
  assert.equal((await gddState(`${base}/api/gdd?project=${encodeURIComponent(restored.imported[0].id)}`)).markdown, changedGdd);
  assert.equal(restoredSkill.proofs.length, 1);
  assert.equal(restoredSkill.proofs[0].linked, true);
  assert.ok(restoredSkill.proofs[0].source.frameContext.includes("현재 승인 시안 없음"));
  assert.match(restoredSkill.proofs[0].source.href, new RegExp(`project=${restored.imported[0].id}&`));
  const crossProjectReply = await fetch(restoredAssetUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(previewInput) });
  assert.equal(crossProjectReply.status, 400);
  assert.match((await crossProjectReply.json()).error, /프로젝트 또는 A\/B 캡처/);
  const restoredPlaytest = await fetch(base + "/api/playtests?" + new URLSearchParams({ project: restored.imported[0].id, id: playtest.sessionId }));
  assert.equal(restoredPlaytest.status, 200);
  assert.deepEqual((await restoredPlaytest.json()).report, playtest, "복원된 프로젝트의 플레이테스트 이력 유지");
  const restoredFeedback = await fetch(base + "/api/playtests?project=" + encodeURIComponent(restored.imported[0].id) + feedbackQuery);
  assert.deepEqual((await restoredFeedback.json()).feedback, savedFeedback, "원본 기록과 함께 팀 의견 복원");

  const readiness = await (await fetch(`${base}/api/readiness`, { signal: AbortSignal.timeout(10_000) })).json();
  assert.equal(readiness.ok, true);
  assert.equal(typeof readiness.codex.authenticated, "boolean");
  assert.equal(readiness.desktop, false);
  const modelsResponse = await fetch(`${base}/api/models`);
  assert.equal(modelsResponse.status, 200, "OpenClaw 설정 없이 구독 모델 조회");
  const allocationResponse = await fetch(`${base}/api/subscription-allocation`);
  assert.equal(allocationResponse.status, 200);
  const allocation = await allocationResponse.json();
  assert.equal(allocation.config.revision, 0);
  assert.equal(allocation.roster.length, 21);
  const change = async (action, config, revision) => fetch(`${base}/api/subscription-allocation`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, config, revision }),
  });
  const preview = await (await change("preview", allocation.config)).json();
  assert.equal(Object.keys(preview.assignments).length, 21);
  assert.equal(fs.existsSync(path.join(data, "config/subscription-allocation.json")), false);
  assert.equal((await change("apply", preview, 0)).status, 200);
  assert.equal((await change("apply", preview, 0)).status, 409, "동시 수정 충돌 차단");
  const restoredAllocation = await (await change("restore", {}, 1)).json();
  assert.deepEqual(restoredAllocation.assignments, {});
  const previousPid = child.pid;
  child.kill();
  await closed;
  child = startRuntime();
  closed = watchRuntime(child);
  await waitForRuntime();
  assert.notEqual(child.pid, previousPid);
  assert.equal((await gddState()).markdown, changedGdd);
  const reopened = await fetch(assetUrl + "&id=" + asset.id);
  assert.equal(reopened.status, 200, await reopened.clone().text());
  assert.deepEqual((await reopened.json()).record, asset, "런타임 재시작 후 원본·수정본·승인 이력 유지");
  await downloadSource(assetUrl);
  await checkBuildEvidence(assetUrl);
  assert.deepEqual(await freshReviews(assetUrl), finalReviews);
  assert.deepEqual((await (await fetch(playtestsUrl + "&id=" + playtest.sessionId)).json()).report, playtest, "런타임 재시작 후 플레이테스트 이력 유지");
  assert.deepEqual((await (await fetch(playtestsUrl + feedbackQuery)).json()).feedback, savedFeedback, "런타임 재시작 후 팀 의견 유지");
  console.log("✅ 에셋 대장 smoke 통과: 원본/리터치, 반려·채택·복원, PSD 및 Windows A/B 증거, 백업 복원, 새 프로세스 재조회");
  console.log(`✅ 런타임 smoke 통과: port=${port}`);
} finally {
  if (comfyMock) { comfyMock.closeAllConnections(); await new Promise(resolve => comfyMock.close(resolve)); }
  child.kill();
  await closed;
  fs.rmSync(data, { recursive: true, force: true });
}
