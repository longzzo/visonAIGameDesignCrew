// node webapp/scripts/check-office-reports.mjs "…/win-unpacked/Vision Engine.exe"
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";

async function reserve() {
  const socket = createServer();
  await new Promise(done => socket.listen(0, "127.0.0.1", done));
  return { port: socket.address().port, release: () => socket.close() };
}

const exe = resolve(process.argv[2]);
assert(existsSync(exe));
const profile = mkdtempSync(join(tmpdir(), "ve-office-"));
const mcp = join(profile, "mcp.json");
writeFileSync(mcp, '{"servers":[],"assignments":{}}');
const ui = await reserve(), debug = await reserve();
ui.release();
debug.release();
const child = spawn(exe, ["--remote-debugging-port=" + debug.port], {
  windowsHide: true, stdio: "ignore",
  env: { ...process.env, VE_RUNTIME_PORT: String(ui.port), VE_USER_DATA_DIR: profile,
    VE_DATA_ROOT: join(profile, "vision-engine-data"), VE_SKIP_DATA_MIGRATION: "1",
    VE_SKIP_OPENCLAW_SETUP: "1", VE_SKIP_OPENCLAW_GATEWAY: "1", VE_DISABLE_UPDATES: "1",
    VE_OPENCLAW_HOME: profile, VE_MCP_CONFIG: mcp, VE_VAULT_DIR: join(profile, "vault") },
});
let browser;
try {
  for (let attempt = 0; attempt < 120 && child.exitCode === null; attempt++) {
    try {
      browser = await puppeteer.connect({ browserURL: "http://127.0.0.1:" + debug.port });
      break;
    } catch { await wait(250); }
  }
  assert(browser, "앱 창을 찾지 못했습니다.");
  const target = await browser.waitForTarget(t => t.type() === "page" &&
    ["localhost", "127.0.0.1"].some(host => t.url().startsWith("http://" + host + ":" + ui.port + "/")));
  const page = await target.page();
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem("ve-onboarded", "1");
    localStorage.setItem("ve-last-view", "office");
  });
  await page.reload();
  const report = 'button[title="보고서함"]';
  for (const width of [800, 1024, 1280, 1440, 1920]) {
    await page.setViewport({ width, height: 800 });
    await page.waitForSelector(report, { visible: true });
    const ok = await page.$eval(report, button => {
      const r = button.getBoundingClientRect(), p = button.parentElement.getBoundingClientRect();
      return button.innerText.includes("보고서") && button.scrollWidth <= button.clientWidth &&
        r.left >= p.left && r.right <= p.right &&
        button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    assert(ok, width + "px에서 보고서 버튼이 가려졌습니다.");
    await page.click(report);
    await page.waitForFunction(() => document.querySelector(".doc-tab.on")?.textContent.includes("보고서"));
    await page.click('[title="닫기 (Esc)"]');
    await page.waitForSelector(".doc-tab", { hidden: true });
    console.log(width + "px 보고서 열기·닫기 통과");
  }
} finally {
  await browser?.disconnect();
  child.kill();
}
