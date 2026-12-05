import { MAX_ORIGINALS, retouchCount } from "../shared/asset-capacity.ts";
import crypto from "node:crypto";
import { digest } from "./goal-workspace.mjs";
import { readAsset, addAssetImage, updateAssetGeneration } from "./asset-store.mjs";
import { processIsAlive } from "./workspace-lease.mjs";

const fail = message => { throw new Error(message); };
const classes = ["CheckpointLoaderSimple", "EmptyLatentImage", "CLIPTextEncode", "KSampler", "VAEDecode", "SaveImage"];
const submitting = new Set();
const endpoint = port => {
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) fail("ComfyUI 로컬 포트는 1024~65535 정수여야 합니다.");
  return `http://127.0.0.1:${port}`;
};
const text = (value, max, optional = false) => {
  if (typeof value !== "string" || value.length > max || /[\0\uFFFD]/.test(value) || !optional && !value.trim()) fail("ComfyUI 생성 입력을 확인하세요.");
  return value.trim();
};
async function request(port, route, { body, binary = false, limit = 512 * 1024 } = {}) {
  let response;
  try { response = await fetch(endpoint(port) + route, { method: body ? "POST" : "GET", redirect: "error", credentials: "omit",
    headers: body ? { "Content-Type": "application/json" } : {}, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) }); }
  catch { fail(`ComfyUI 연결·응답을 확인할 수 없습니다. 이 PC의 ${port} 포트와 ComfyUI 실행 상태를 확인하세요. 제출 요청은 자동 재전송하지 않습니다.`); }
  if (!response.ok) { await response.body?.cancel(); fail(`ComfyUI HTTP ${response.status}. 요청 상태를 확인하세요.`); }
  if (!response.body) fail("ComfyUI 응답 본문이 없습니다.");
  const reader = response.body.getReader(), chunks = []; let length = 0;
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; length += value.length;
      if (length > limit) fail("ComfyUI 응답이 크기 제한을 넘었습니다."); chunks.push(value); }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; } finally { reader.releaseLock(); }
  const data = Buffer.concat(chunks);
  return binary ? data : JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
}
function names(value) {
  if (!Array.isArray(value) || value.length > 2000 || value.some(name => typeof name !== "string" || !name || name.length > 240 || /[\0\r\n]/.test(name))) fail("ComfyUI 모델·샘플러 목록을 확인할 수 없습니다.");
  return value;
}
export async function checkComfy(port) {
  endpoint(port);
  const objects = await Promise.all(classes.map(async name => {
    const result = await request(port, `/object_info/${name}`); if (!result?.[name]?.input?.required) fail(`ComfyUI 기본 노드가 없습니다: ${name}`);
    return result[name];
  }));
  const models = names(objects[0].input.required.ckpt_name?.[0]);
  const samplers = names(objects[3].input.required.sampler_name?.[0]), schedulers = names(objects[3].input.required.scheduler?.[0]);
  if (!models.length) fail("설치된 ComfyUI 체크포인트 모델이 없습니다. 모델 다운로드는 자동 실행하지 않습니다.");
  return { endpoint: endpoint(port), models, samplers, schedulers,
    notice: "이 PC의 기본 체크포인트 텍스트→이미지 워크플로를 사용합니다. SD/SDXL 계열 호환 여부와 모델 라이선스는 직접 확인하세요. 모델 설치·다운로드·외부 API·사용자 워크플로 실행은 하지 않습니다." };
}
export function previewComfyGeneration(project, id, revision, input) {
  const record = readAsset(project, id);
  if (record.revision !== revision || record.status === "approved" || record.candidates.length - retouchCount(record.candidates) >= MAX_ORIGINALS) fail("현재 미승인 명세와 시안 수를 확인하세요.");
  const spec = record.spec;
  if (spec.format !== "png" || [spec.width, spec.height].some(value => value < 64 || value > 2048 || value % 8)) fail("기본 ComfyUI 생성은 PNG, 64~2048px의 8배수 크기만 지원합니다. 다른 규격은 별도 명세 또는 파일 가져오기를 사용하세요.");
  const port = input?.port; endpoint(port);
  const model = text(input.model, 240), prompt = text(input.prompt, 1500), negative = text(input.negative || "", 500, true);
  if (!Number.isSafeInteger(input.seed) || input.seed < 0 || input.seed > 4294967295 || !Number.isSafeInteger(input.steps) || input.steps < 1 || input.steps > 50
    || typeof input.cfg !== "number" || !Number.isFinite(input.cfg) || input.cfg < 1 || input.cfg > 20) fail("시드·단계 수·CFG 범위를 확인하세요.");
  const sampler = text(input.sampler, 100), scheduler = text(input.scheduler, 100);
  const positive = `${prompt}\nPurpose: ${spec.purpose}\nPalette: ${spec.palette.join(", ") || "unspecified"}`;
  const settings = { port, model, prompt, negative, seed: input.seed, steps: input.steps, cfg: input.cfg, sampler, scheduler };
  const workflow = {
    "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: model } },
    "2": { class_type: "EmptyLatentImage", inputs: { width: spec.width, height: spec.height, batch_size: 1 } },
    "3": { class_type: "CLIPTextEncode", inputs: { text: positive, clip: ["1", 1] } },
    "4": { class_type: "CLIPTextEncode", inputs: { text: negative, clip: ["1", 1] } },
    "5": { class_type: "KSampler", inputs: { seed: settings.seed, steps: settings.steps, cfg: settings.cfg, sampler_name: sampler, scheduler,
      denoise: 1, model: ["1", 0], positive: ["3", 0], negative: ["4", 0], latent_image: ["2", 0] } },
    "6": { class_type: "VAEDecode", inputs: { samples: ["5", 0], vae: ["1", 2] } },
    "7": { class_type: "SaveImage", inputs: { images: ["6", 0], filename_prefix: "VisionEngine" } },
  };
  const previewHash = digest(JSON.stringify({ project, id, revision, specHash: record.specHash, settings, workflow }));
  return { settings, workflow, previewHash, endpoint: endpoint(port), positive, negative, width: spec.width, height: spec.height,
    notice: `생성은 로컬 GPU를 사용하고 ComfyUI 출력 폴더와 이 프로젝트에 원본·프롬프트를 보존합니다. 참고 이미지 ${record.references.length}개는 전송하지 않습니다. 팔레트는 텍스트 조건이며 일치 보장이 아닙니다. 기본 생성은 투명 배경을 보장하지 않으므로 실제 알파 검사 후 승인해야 합니다. 모델 라이선스는 확인 필요로 기록합니다.` };
}
export async function startComfyGeneration(project, id, revision, input) {
  if (input?.confirmed !== true) fail("로컬 GPU 사용·입력 전송·결과 보존 동의가 필요합니다.");
  const preview = previewComfyGeneration(project, id, revision, input);
  if (input.previewHash !== preview.previewHash) fail("생성 전송 내용을 다시 미리 보세요.");
  const catalog = await checkComfy(input.port);
  if (!catalog.models.includes(preview.settings.model) || !catalog.samplers.includes(preview.settings.sampler) || !catalog.schedulers.includes(preview.settings.scheduler)) fail("선택 모델·샘플러가 현재 ComfyUI에 없습니다.");
  const jobId = crypto.randomUUID();
  const workflow = structuredClone(preview.workflow); workflow["7"].inputs.filename_prefix = `VisionEngine/${jobId}`;
  let record = updateAssetGeneration(project, id, revision, (previous, current) => {
    if (previous) {
      if (input.newRequest !== true || !["collected", "failed", "abandoned"].includes(previous.status)) fail("이전 생성 상태를 확인하세요. 자동 재전송하지 않습니다.");
      current.generationHistory ||= [];
      if (current.generationHistory.length >= 20) fail("이 명세의 생성 이력이 20개에 도달했습니다. 새 명세를 사용하세요.");
      current.generationHistory.push(previous);
    }
    return { jobId, status: "submitting", pid: process.pid, startedAt: Date.now(), port: preview.settings.port, settings: preview.settings, workflow,
      requestHash: digest(JSON.stringify({ settings: preview.settings, workflow })), previewHash: preview.previewHash, promptId: null };
  });
  const update = change => {
    const current = readAsset(project, id);
    return updateAssetGeneration(project, id, current.revision, job => { if (job?.jobId !== jobId) fail("생성 작업이 변경되었습니다."); return { ...job, ...change }; });
  };
  submitting.add(jobId);
  try {
    const response = await request(input.port, "/prompt", { body: { prompt: workflow, client_id: jobId } });
    if (response.error || response.node_errors && Object.keys(response.node_errors).length || typeof response.prompt_id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(response.prompt_id)) fail("ComfyUI 요청 결과·작업 ID를 확인할 수 없습니다.");
    record = update({ status: "queued", promptId: response.prompt_id });
  } catch (error) {
    // POST 응답 유실은 미실행 증거가 아니다. 재전송하지 않고 사용자의 큐 확인을 요구한다.
    record = update({ status: "unknown", error: String(error.message || error).slice(0, 600) });
  } finally { submitting.delete(jobId); }
  return record;
}
export async function collectComfyGeneration(project, id, revision) {
  const before = readAsset(project, id), job = before.generation;
  if (before.revision !== revision || before.status === "approved" || job?.status !== "queued" || !/^[a-zA-Z0-9_-]{1,128}$/.test(job.promptId)) fail("결과를 확인할 현재 ComfyUI 작업이 없습니다.");
  const history = await request(job.port, `/history/${encodeURIComponent(job.promptId)}`, { limit: 2 * 1024 * 1024 });
  const entry = history[job.promptId];
  if (!entry) return { record: before, pending: true, notice: "아직 결과가 없습니다. ComfyUI 큐를 확인하세요. 재전송하지 않았습니다." };
  if (!Array.isArray(entry.prompt) || entry.prompt[1] !== job.promptId || digest(JSON.stringify(entry.prompt[2])) !== digest(JSON.stringify(job.workflow))) fail("ComfyUI 결과의 원본 요청이 저장된 작업과 다릅니다.");
  if (entry.status?.status_str === "error" || entry.status?.messages?.some(item => ["execution_error", "execution_interrupted"].includes(item?.[0]))) {
    return { record: updateAssetGeneration(project, id, revision, current => ({ ...current, status: "failed", finishedAt: Date.now(), error: "ComfyUI 실행 실패 또는 중단. 서버 작업 기록을 확인하세요." })), pending: false };
  }
  if (entry.status?.completed !== true || entry.status?.status_str !== "success") fail("ComfyUI 완료 증거가 없습니다. 생성 완료로 처리하지 않았습니다.");
  // 다른 큐 작업의 출력이나 예전 서버 결과를 이 생성 요청으로 받아들이지 않는다.
  const images = entry.outputs?.["7"]?.images;
  if (!Array.isArray(images) || images.length !== 1) fail("ComfyUI 출력 이미지 한 개가 필요합니다.");
  const output = images[0];
  if (output.type !== "output" || typeof output.filename !== "string" || !/^[a-zA-Z0-9_.-]{1,200}\.png$/.test(output.filename) || output.filename.includes("..")
    || output.subfolder !== "VisionEngine" || !output.filename.startsWith(`${job.jobId}_`)) fail("ComfyUI 출력 경로가 이 작업과 일치하지 않습니다.");
  const query = new URLSearchParams({ filename: output.filename, subfolder: output.subfolder, type: "output" });
  const data = await request(job.port, `/view?${query}`, { binary: true, limit: 4 * 1024 * 1024 });
  const current = readAsset(project, id);
  if (current.generation?.jobId !== job.jobId || current.generation.status !== "queued") fail("결과 수집 중 생성 작업이 변경되었습니다.");
  const added = await addAssetImage(project, id, current.revision, { kind: "candidate", origin: "ai_generated", consent: true, name: output.filename, base64: data.toString("base64"),
    provenance: { tool: "ComfyUI · 로컬 기본 워크플로", model: job.settings.model, settings: JSON.stringify(job.settings),
      source: `${endpoint(job.port)} / prompt ${job.promptId}`, licenseStatus: "unknown", licenseNotes: "모델·체크포인트 라이선스와 출력 사용 조건 확인 필요" } });
  if (!added.record.candidates.some(image => image.raster.sha256 === digest(data))) fail("동일 원본이 참고 이미지로만 보존되어 있습니다. 시안 수집 완료로 처리하지 않았습니다.");
  const record = updateAssetGeneration(project, id, added.record.revision, value => {
    if (value?.jobId !== job.jobId) fail("결과 수집 작업이 변경되었습니다.");
    return { ...value, status: "collected", finishedAt: Date.now(), output, imageId: `image-${digest(data)}` };
  });
  return { record, pending: false, notice: "결과를 시안으로 보존했습니다. 규격·스타일·라이선스 검토 후 승인하세요." };
}
export function abandonComfyGeneration(project, id, revision, input) {
  if (input?.externalStopped !== true) fail("ComfyUI에서 이전 작업이 종료됐는지 직접 확인하세요.");
  return updateAssetGeneration(project, id, revision, previous => {
    if (!previous || !["submitting", "unknown", "queued"].includes(previous.status)) fail("확인할 미완료 생성 작업이 없습니다.");
    if (submitting.has(previous.jobId) || previous.status === "submitting" && previous.pid !== process.pid && processIsAlive(previous.pid)) fail("이전 서버의 제출 요청이 아직 종료되지 않았습니다.");
    return { ...previous, status: "abandoned", finishedAt: Date.now(), notice: "사용자가 외부 작업 종료를 확인함. 앱은 큐 삭제·전체 중단을 호출하지 않음." };
  });
}
