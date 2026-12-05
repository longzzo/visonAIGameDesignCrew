import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createCanvas } from "@napi-rs/canvas";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAsset, readAsset, rebindRestoredAsset, addAssetImage, approveAsset } from "../server/asset-store.mjs";
import { checkComfy, previewComfyGeneration, startComfyGeneration, collectComfyGeneration, abandonComfyGeneration } from "../server/asset-comfy.mjs";

let temp: string, record: any, port: number, server: http.Server, posts: number, workflow: any, jobId: string;
let mode: string, hold: (() => void) | undefined;
const input = () => ({ port, model: "fixture.safetensors", prompt: "민트색 아이콘", negative: "text", seed: 1, steps: 10, cfg: 7, sampler: "euler", scheduler: "normal" });
const preview = (extra = {}) => previewComfyGeneration("test", record.id, record.revision, { ...input(), ...extra });
const start = (extra = {}) => startComfyGeneration("test", record.id, record.revision, { ...input(), previewHash: preview().previewHash, confirmed: true, ...extra });
const collect = () => collectComfyGeneration("test", record.id, record.revision);
beforeEach(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-comfy-")); vi.stubEnv("VE_DATA_ROOT", temp);
  const data = path.join(temp, "workspace/projects/test"); fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(path.join(data, "project.json"), "{}");
  record = createAsset("test", { title: "생성 검증", kind: "icon", purpose: "HUD", brief: "테스트", width: 64, height: 64, format: "png", alpha: "opaque", palette: ["#6de0a5"], commercial: false });
  posts = 0; mode = "success"; hold = undefined;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, "http://local"); res.setHeader("Content-Type", "application/json");
    if (url.pathname.startsWith("/object_info/")) {
      const name = url.pathname.split("/").at(-1)!;
      if (mode === "redirect") { res.writeHead(302, { Location: "http://example.com/" }); return res.end(); }
      const required = name === "CheckpointLoaderSimple" ? { ckpt_name: [mode === "no-model" ? [] : ["fixture.safetensors"]] } : name === "KSampler" ? { sampler_name: [["euler"]], scheduler: [["normal"]] } : {};
      return res.end(JSON.stringify({ [name]: { input: { required } } }));
    }
    if (url.pathname === "/prompt") {
      posts++; expect((readAsset("test", record.id) as any).generation.status).toBe("submitting");
      let raw = ""; for await (const chunk of req) raw += chunk; const body = JSON.parse(raw); workflow = body.prompt; jobId = body.client_id;
      if (mode === "hold") await new Promise<void>(resolve => { hold = resolve; });
      if (mode === "lost") { res.destroy(); return; }
      return res.end(JSON.stringify({ prompt_id: "prompt-test", node_errors: {} }));
    }
    if (url.pathname.startsWith("/history/")) {
      if (mode === "pending") return res.end("{}");
      const saved = structuredClone(workflow); if (mode === "wrong-workflow") saved["3"].inputs.text = "다른 작업";
      return res.end(JSON.stringify({ "prompt-test": { prompt: [0, "prompt-test", saved, {}, ["7"]],
        status: { completed: mode !== "incomplete", status_str: mode === "failed" ? "error" : "success" },
        outputs: { "7": { images: mode === "no-image" ? [] : [{ type: "output", subfolder: "VisionEngine", filename: mode === "wrong-path" ? "other_00001_.png" : `${jobId}_00001_.png` }] } } } }));
    }
    if (url.pathname === "/view") {
      if (mode === "oversized") return res.end(Buffer.alloc(4 * 1024 * 1024 + 1));
      if (mode === "invalid-image") return res.end("invalid");
      const canvas = createCanvas(64, 64), ctx = canvas.getContext("2d"); ctx.fillStyle = "#6de0a5"; ctx.fillRect(0, 0, 64, 64);
      return res.end(canvas.toBuffer("image/png"));
    }
    res.writeHead(404); res.end("{}");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); port = (server.address() as any).port;
});
afterEach(async () => { hold?.(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });

it("목록과 미리보기는 생성하지 않고 기본 노드·프롬프트·명세를 보여준다", async () => {
  expect((await checkComfy(port)).models).toEqual(["fixture.safetensors"]);
  const p = preview(); expect(p.positive).toContain("#6de0a5"); expect(Object.keys(p.workflow as any)).toHaveLength(7); expect(posts).toBe(0);
  await expect(start({ confirmed: false })).rejects.toThrow(/동의/);
  await expect(start({ previewHash: "stale" })).rejects.toThrow(/미리/); expect(posts).toBe(0);
});
it("제출 기록을 먼저 보존하고 완료 원본을 미승인 시안으로 수집한다", async () => {
  record = await start(); expect(record.generation.status).toBe("queued"); expect(record.candidates).toHaveLength(0);
  const result = await collect(); expect(result.record.status).toBe("review"); expect(result.record.approval).toBeNull();
  expect((result.record as any).generation.status).toBe("collected"); expect(result.record.candidates[0]).toMatchObject({ origin: "ai_generated", raster: { width: 64, height: 64 }, inspection: { passed: true }, provenance: { model: "fixture.safetensors", licenseStatus: "unknown" } });
  record = result.record; await expect(start()).rejects.toThrow(/이전/); expect(posts).toBe(1);
  record = await start({ newRequest: true }); expect(posts).toBe(2); expect(record.generationHistory).toHaveLength(1);
});
it("누락 결과는 대기로 유지하고 모듈 재시작 이후에도 POST 없이 기존 ID를 수집한다", async () => {
  record = await start(); mode = "pending"; expect((await collect()).pending).toBe(true); expect(posts).toBe(1);
  vi.resetModules(); const resumed = await import("../server/asset-comfy.mjs"); mode = "success";
  expect((await resumed.collectComfyGeneration("test", record.id, record.revision)).record.candidates).toHaveLength(1); expect(posts).toBe(1);
});
it.each(["wrong-workflow", "incomplete", "no-image", "wrong-path", "invalid-image", "oversized"])("%s 결과를 생성 완료로 처리하지 않는다", async bad => {
  record = await start(); mode = bad; await expect(collect()).rejects.toThrow();
  expect(readAsset("test", record.id).candidates).toHaveLength(0); expect((readAsset("test", record.id) as any).generation.status).toBe("queued"); expect(posts).toBe(1);
});
it("실행 실패와 제출 응답 유실을 구분하고 자동 재전송을 금지한다", async () => {
  mode = "lost"; record = await start(); expect(record.generation.status).toBe("unknown"); await expect(start({ newRequest: true })).rejects.toThrow(/이전/); expect(posts).toBe(1);
  expect(() => abandonComfyGeneration("test", record.id, record.revision, {})).toThrow(/직접/);
  record = abandonComfyGeneration("test", record.id, record.revision, { externalStopped: true });
  mode = "success"; record = await start({ newRequest: true }); mode = "failed";
  expect((await collect()).record.generation?.status).toBe("failed"); expect(posts).toBe(2);
});
it("미종료 제출을 해제·중복 제출하지 않으며 백업 복원은 큐 연결을 해제한다", async () => {
  mode = "hold"; const pending = start(); await vi.waitFor(() => expect(hold).toBeTypeOf("function"));
  record = readAsset("test", record.id); expect(() => abandonComfyGeneration("test", record.id, record.revision, { externalStopped: true })).toThrow(/종료/);
  await expect(start({ newRequest: true })).rejects.toThrow(/이전/); hold!(); record = await pending;
  const restored = rebindRestoredAsset(record, "test", "restored"); expect(restored.generation?.status).toBe("abandoned"); expect(posts).toBe(1);
});
it("잘못된 포트·없는 모델·리다이렉트를 거부하고 설치하거나 외부로 전송하지 않는다", async () => {
  expect(() => preview({ port: 80 })).toThrow(/포트/); expect(() => preview({ steps: 100 })).toThrow(/범위/);
  mode = "no-model"; await expect(checkComfy(port)).rejects.toThrow(/모델/); mode = "redirect"; await expect(checkComfy(port)).rejects.toThrow(); expect(posts).toBe(0);
});
it("미수집 생성 작업이 있으면 다른 시안을 승인해 작업을 숨길 수 없다", async () => {
  record = await start(); const canvas = createCanvas(64, 64); canvas.getContext("2d").fillRect(0, 0, 64, 64);
  record = (await addAssetImage("test", record.id, record.revision, { kind: "candidate", consent: true, name: "other.png", base64: canvas.toBuffer("image/png").toString("base64"), provenance: { tool: "test", licenseStatus: "unknown" } })).record;
  await expect(approveAsset("test", record.id, record.revision, { candidateId: record.candidates[0].id, confirmed: true, styleReviewed: true, acknowledgeLicense: true, notes: "검수" })).rejects.toThrow(/ComfyUI/);
});
it("디스크에서 요청 워크플로가 바뀌면 수집·재전송 전에 감지한다", async () => {
  record = await start(); const file = path.join(temp, "workspace/projects/test/asset-pipeline", `${record.id}.json`);
  const altered = JSON.parse(fs.readFileSync(file, "utf8")); altered.generation.workflow["3"].inputs.text = "변경"; fs.writeFileSync(file, JSON.stringify(altered));
  await expect(collect()).rejects.toThrow(/손상/); expect(posts).toBe(1);
});
