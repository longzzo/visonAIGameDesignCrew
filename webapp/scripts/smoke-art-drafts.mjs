import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
// node webapp/scripts/smoke-art-drafts.mjs <Windows 배포 폴더>
const build = path.resolve(process.argv[2]);
const exe = path.join(build, "win-unpacked", "Vision Engine.exe");
assert(fs.existsSync(exe));
const assets = path.join(path.dirname(exe), "resources/vision-engine/webapp/dist/assets");
const chunks = fs.readdirSync(assets).filter(name => /^ArtStudio-.*\.js$/.test(name));
assert.equal(chunks.length, 1);
const sha = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const dir = fs.mkdtempSync(path.join(build, "draft-qa-"));
console.log(dir);
const profile = fs.mkdtempSync(path.join(dir, "profile-"));
const root = path.join(profile, "vision-engine-data");
process.env.VE_DATA_ROOT = root;
fs.mkdirSync(path.join(root, "workspace/projects/art-retouch-demo"), {
  recursive: true,
});
fs.writeFileSync(
  path.join(root, "workspace/projects/art-retouch-demo/project.json"),
  JSON.stringify({ id: "art-retouch-demo", name: "아트 검토 시험" })
);
const port = await new Promise((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const vault = path.join(profile, "vault");
fs.mkdirSync(vault);
const web = fileURLToPath(new URL("../", import.meta.url));
const pp = createRequire(path.join(web, "package.json"))("puppeteer-core");
const url = "http://127.0.0.1:" + port;
const mcp = path.join(profile, "mcp.json");
fs.writeFileSync(mcp, '{"servers":[],"assignments":{}}');
const debug = await new Promise((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const runtime = spawn(exe, ["--remote-debugging-port=" + debug], {
  windowsHide: true,
  stdio: "ignore",
  env: {
    ...process.env,
    VE_USER_DATA_DIR: profile,
    VE_SKIP_DATA_MIGRATION: "1",
    VE_SKIP_OPENCLAW_SETUP: "1",
    VE_SKIP_OPENCLAW_GATEWAY: "1",
    VE_DISABLE_UPDATES: "1",
    VE_VAULT_DIR: vault,
    VE_MCP_CONFIG: mcp,
    VE_OPENCLAW_HOME: profile,
    VE_RUNTIME_PORT: String(port),
  },
});
let browser, page;
try {
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(url + "/api/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await new Promise((r) => setTimeout(r, 200));
  }
  for (let i = 0; i < 200; i++) {
    try {
      browser = await pp.connect({ browserURL: "http://127.0.0.1:" + debug });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  const tab = await browser.waitForTarget(
    (t) =>
      t.type() === "page" &&
      (t.url().startsWith(url + "/") ||
        t.url().startsWith("http://localhost:" + port + "/")),
    { timeout: 90000 }
  );
  page = await tab.page();
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem("ve-onboarded", "1");
    localStorage.setItem("ve-active-project", "art-retouch-demo");
    localStorage.setItem("ve-last-view", "data");
  });
  await page.reload();
  await page.waitForSelector(".view-tabs");
  const project = "art-retouch-demo";
  const post = async (input) => {
    const res = await fetch(url + "/api/asset-pipeline?project=" + project, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const data = await res.json();
    assert.ok(data.ok, data.error);
    return data.record;
  };
  const spec = {
    title: "검토 시험",
    kind: "icon",
    purpose: "HUD",
    brief: "민트 사각형",
    width: 32,
    height: 32,
    format: "png",
    alpha: "transparent",
    palette: ["#6de0a5"],
    commercial: true,
  };
  const id = (
    await post({ action: "create", spec: { ...spec, title: "다른 에셋" } })
  ).id;
  const pixels = await page.evaluate(() =>
    [8, 10].map((size) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 32;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#6de0a5";
      ctx.fillRect(4, 4, size, size);
      return canvas.toDataURL().split(",")[1];
    })
  );
  let r = await post({ action: "create", spec });
  r = await post({
    action: "add-image",
    kind: "candidate",
    consent: true,
    id: r.id,
    revision: r.revision,
    name: "original.png",
    base64: pixels[0],
    provenance: {
      tool: "테스트 픽셀 생성",
      source: "테스트 전용",
      licenseStatus: "unknown",
    },
  });
  await page.evaluate(
    (detail) =>
      window.dispatchEvent(new CustomEvent("ve:open-asset", { detail })),
    { project, id: r.id }
  );
  const click = (t) => page.locator("::-p-text(" + t + ")").click();
  const field = async (label, tag) => {
    return (
      await page.waitForFunction(
        (l, t) =>
          [...document.querySelectorAll("label")]
            .find((e) => e.textContent.includes(l) && e.querySelector(t))
            ?.querySelector(t),
        { timeout: 3000 },
        label,
        tag
      )
    ).asElement();
  };
  await click("이 시안 검토");
  const file = path.join(dir, "draft.png");
  fs.writeFileSync(file, Buffer.from(pixels[1], "base64"));
  await (await field("PNG·JPEG 파일", "input")).uploadFile(file);
  await click("이미지·출처·설정을 확인했으며");
  await (await field("검토 메모", "textarea")).type("검토 메모 초안");
  await click("선택 시안의 화면·사용 위치");
  await click("이 버전의 검토 의견");
  const approved = await post({
    action: "approve",
    id: r.id,
    revision: r.revision,
    candidateId: r.candidates[0].id,
    author: "검토자 B",
    notes: "팀원 승인",
    confirmed: true,
    styleReviewed: true,
    acknowledgeLicense: true,
  });
  await click("최신 에셋 기록 불러오기");
  const panel = await page.waitForSelector('[aria-label="승인 후 남은 초안"]', {
    visible: true,
    timeout: 5000,
  });
  const draft = await panel.evaluate((e) => ({
    memo: e.querySelector("textarea").value,
    readonly: e.querySelector("textarea").readOnly,
    filename: e.querySelector("a").download,
  }));
  assert.deepEqual(draft, {
    memo: "검토 메모 초안",
    readonly: true,
    filename: "draft.png",
  });
  const locked = await page.evaluate(() =>
    Array.from(document.querySelectorAll("input[type=file]")).some(
      (e) =>
        e.files[0]?.name === "draft.png" &&
        e.matches(":disabled") &&
        !e.getClientRects().length
    )
  );
  assert(locked);
  const client = await page.createCDPSession();
  await client.send("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: profile,
  });
  await click("미제출 파일 저장");
  const saved = path.join(profile, "draft.png");
  for (let i = 0; i < 50 && !fs.existsSync(saved); i++)
    await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(fs.readFileSync(saved), fs.readFileSync(file));
  const choose = async (id) => {
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll("label")).some(
        (l) =>
          l.innerText.includes("저장된 에셋") &&
          l.querySelector("select:not(:disabled)")
      )
    );
    await (await field("저장된 에셋", "select")).select(id);
  };
  const restored = async () => {
    const section = await page.waitForSelector(
      '[aria-label="승인 후 남은 초안"]',
      { timeout: 5000 }
    );
    assert.equal(await section.$eval("textarea", (e) => e.value), draft.memo);
    assert.equal(
      await section.$eval("a", (e) => e.href.split(",")[1]),
      fs.readFileSync(file).toString("base64")
    );
  };
  await choose("");
  await page.waitForSelector('[aria-label="승인 후 남은 초안"]', {
    hidden: true,
    timeout: 4000,
  });
  await choose(r.id);
  await restored();
  const reopen = async (id) =>
    page.evaluate(
      (detail) =>
        window.dispatchEvent(new CustomEvent("ve:open-asset", { detail })),
      { project, id }
    );
  await choose(id);
  await page.waitForSelector('[aria-label="승인 후 남은 초안"]', {
    hidden: true,
    timeout: 4000,
  });
  await click("컨셉 생성·갤러리");
  await click("에셋 명세·시안 검토");
  await restored();
  await page.locator('[title="닫기 (Esc)"]').click();
  await page.waitForSelector('[aria-label="승인 후 남은 초안"]', {
    hidden: true,
    timeout: 4000,
  });
  await reopen(r.id);
  await restored();
  await page.evaluate(() => {
    window.confirm = () => true;
  });
  await click("미제출 초안 지우기");
  await page.waitForSelector('[aria-label="승인 후 남은 초안"]', {
    hidden: true,
    timeout: 4000,
  });
  await choose("");
  await choose(r.id);
  await page.waitForSelector("::-p-text(승인 메모 · 팀원 승인)");
  assert.equal(await page.$('[aria-label="승인 후 남은 초안"]'), null);
  const { record } = await fetch(
    url + "/api/asset-pipeline?project=" + project + "&id=" + r.id
  ).then((r) => r.json());
  assert.equal(record.revision, approved.revision);
  assert.equal(record.approval.notes, "팀원 승인");
  fs.writeFileSync(
    path.join(dir, "return.json"),
    JSON.stringify(
      {
        scope: "isolated Electron + API",
        checkedAt: new Date().toISOString(),
        appSha256: sha(exe),
        artBundle: chunks[0],
        artBundleSha256: sha(path.join(assets, chunks[0])),
        testSha256: sha(fileURLToPath(import.meta.url)),
        draft,
        locked,
        closeAndReopen: true,
        reopen: true,
        switch: true,
        discard: true,
        confirmSimulated: true,
        downloadBytesEqual: true,
        revisionUnchanged: true,
        approval: record.approval.notes,
      },
      null,
      2
    )
  );
} finally {
  await browser?.close();
  runtime.kill();
}
