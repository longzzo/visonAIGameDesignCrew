import { assetLicense } from "../shared/asset-license.ts";
import { MAX_ORIGINALS, MAX_RETOUCHES, retouchCount } from "../shared/asset-capacity.ts";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { acquireWorkspaceLease, inspectWorkspaceLease, recoverWorkspaceLease } from "./workspace-lease.mjs";
import { imageHeader, inspectAssetRaster } from "./handoff-image.mjs";
import { prepareBuildEvidence, verifyBuildEvidence } from "./asset-build-evidence.mjs";
import { FRAME_REPLY_PINS, reviewPacketKey } from "./asset-review-packet.mjs";
import { summarizeAsset } from "./asset-summary.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const fail = message => { throw new Error(message); };
const summaryCache = new Map();
function text(value, label, max = 2000, optional = false) {
  if (typeof value !== "string" || value.length > max || /[\0\uFFFD]/.test(value) || !optional && !value.trim()) fail(`${label} 내용을 확인하세요.`);
  return value.trim();
}
function directory(value) {
  const absolute = path.resolve(value); let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part); const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail("에셋 저장 경로는 연결 없는 실제 폴더여야 합니다.");
  }
  return absolute;
}
function projectDirectory(project) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(project)) fail("프로젝트 ID를 확인하세요.");
  const root = directory(path.join(process.env.VE_DATA_ROOT || process.env.VE_REPO_ROOT || repo, "workspace/projects", project));
  regular(path.join(root, "project.json"), 1024 * 1024); return root;
}
function regular(file, max = 32 * 1024 * 1024) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > max) fail("에셋 파일 경로·크기를 확인하세요.");
  return fs.readFileSync(file);
}
function folder(project, create = false) {
  const target = path.join(projectDirectory(project), "asset-pipeline");
  if (create && !fs.existsSync(target)) fs.mkdirSync(target);
  return fs.existsSync(target) ? directory(target) : target;
}
function file(project, id) {
  if (!/^asset-[a-f0-9-]{36}$/.test(id)) fail("에셋 ID를 확인하세요.");
  return path.join(folder(project), `${id}.json`);
}
function locked(project, fn) {
  const root = projectDirectory(project);
  const acquire = () => acquireWorkspaceLease(root, { action: "asset-record", project });
  let lease;
  try { lease = acquire(); }
  catch (error) {
    const prior = inspectWorkspaceLease(root);
    if (!prior || prior.alive || prior.externalPending || prior.childPid !== undefined ||
        prior.owner?.action !== "asset-record" || prior.owner.project !== project) throw error;
    recoverWorkspaceLease(root, prior.token);
    lease = acquire();
  }
  try { folder(project, true); return fn(); } finally { lease.release(); }
}
function write(record) {
  const json = JSON.stringify(record);
  if (Buffer.byteLength(json) > 32 * 1024 * 1024) fail("에셋 기록이 저장 한도를 넘습니다.");
  const target = file(record.project, record.id), temp = `${target}.${crypto.randomUUID()}.tmp`;
  if (fs.existsSync(target)) regular(target);
  const fd = fs.openSync(temp, "wx");
  try { fs.writeFileSync(fd, json); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.renameSync(temp, target); } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
  summaryCache.delete(target);
  return record;
}
export function normalizeAssetSpec(input) {
  if (!input || !["icon", "background", "texture", "ui"].includes(input.kind) || !["png", "jpeg"].includes(input.format)
    || !["transparent", "clear_pixels", "opaque", "any"].includes(input.alpha)) fail("에셋 용도·형식·투명도 명세를 확인하세요.");
  for (const key of ["width", "height"]) if (!Number.isSafeInteger(input[key]) || input[key] < 1 || input[key] > 8192) fail("에셋 크기는 1~8192px 정수여야 합니다.");
  if (input.width * input.height > 10_000_000 || input.format === "jpeg" && ["transparent", "clear_pixels"].includes(input.alpha)) fail("픽셀 상한 또는 JPEG 투명도 조건을 확인하세요.");
  if (!Array.isArray(input.palette) || input.palette.length > 12 || input.palette.some(color => !/^#[a-f0-9]{6}$/i.test(color))) fail("팔레트는 #RRGGBB 색상 최대 12개입니다.");
  return { title: text(input.title, "에셋 이름", 160), kind: input.kind, purpose: text(input.purpose, "사용 위치·용도"),
    brief: text(input.brief, "제작 요청", 4000), width: input.width, height: input.height, format: input.format, alpha: input.alpha,
    palette: [...new Set(input.palette.map(color => color.toLowerCase()))], commercial: input.commercial === true };
}
function validate(record, project, id) {
  if (!record || record.schemaVersion !== 1 || record.project !== project || record.id !== id || !Number.isSafeInteger(record.revision) || record.revision < 1
    || !["draft", "review", "approved"].includes(record.status) || !Array.isArray(record.candidates) || record.candidates.length > MAX_ORIGINALS + MAX_RETOUCHES
    || !Array.isArray(record.references) || record.references.length > 3 || !Array.isArray(record.history)) fail("에셋 기록이 손상되었습니다.");
  if (sha(JSON.stringify(normalizeAssetSpec(record.spec))) !== record.specHash) fail("에셋 명세가 변경되거나 손상되었습니다.");
  const ids = new Set();
  for (const image of [...record.candidates, ...record.references]) {
    if (!/^image-[a-f0-9]{64}$/.test(image.id) || ids.has(image.id) || typeof image.base64 !== "string" || image.base64.length > 5_592_408
      || sha(Buffer.from(image.base64, "base64")) !== image.raster.sha256 || image.id !== `image-${image.raster.sha256}`) fail("에셋 이미지 무결성 확인에 실패했습니다.");
    ids.add(image.id);
    if (image.origin !== undefined && !assetOrigins.includes(image.origin)) fail("에셋 제작 방식이 손상되었습니다.");
    const bytes = Buffer.from(image.base64, "base64"), header = imageHeader(bytes);
    if (bytes.toString("base64") !== image.base64 || image.raster.bytes !== bytes.length || Object.keys(header).some(key => image.raster[key] !== header[key])
      || JSON.stringify(provenance(image.provenance)) !== JSON.stringify(image.provenance)) fail("에셋 이미지 규격·출처가 손상되었습니다.");
  }
  const revisions = retouchCount(record.candidates);
  if (revisions > MAX_RETOUCHES || record.candidates.length - revisions > MAX_ORIGINALS) fail("에셋 원본 또는 리터치 버전 수를 확인하세요.");
  const candidates = new Map();
  for (const image of record.candidates) {
    if (image.retouch) {
      requestInfo(image.artRequest);
      const normalized = normalizeRetouch(image.retouch, candidates);
      if (JSON.stringify(image.retouch) !== JSON.stringify(normalized)) fail("리터치 버전 연결이 손상되었습니다.");
    }
    candidates.set(image.id, image);
  }
  for (const event of record.history) {
    if (event.action === "mesh_review") {
      meshProvenance(event.meshProvenance);
      const file = record.editableSources?.find(source => source.candidateId === event.candidateId);
      if (!file?.name.toLowerCase().endsWith(".obj") || file.sha256 !== event.meshHash ||
          !["approved", "rejected"].includes(event.decision) || !validReviewTime(event.at) ||
          !reviewAuthor(event.author) || !reviewText(event.notes)) fail("메시 검토 기록이 손상되었습니다.");
    }
    if (!["source_comment", "retouch_comment"].includes(event.action)) continue;
    const candidate = candidates.get(event.candidateId);
    if (!candidate || Boolean(candidate.retouch) !== (event.action === "retouch_comment") || !["team", "ai", "local_ai"].includes(event.source)
        || !validReviewTime(event.at) || !reviewAuthor(event.author) || !commentNotes(event.notes, event.source)) fail("리터치 의견 기록이 손상되었습니다.");
  }
  if (record.editableSources !== undefined) {
    if (!Array.isArray(record.editableSources) || record.editableSources.length > record.candidates.length) fail("편집 원본 목록이 손상되었습니다.");
    const attached = new Set();
    for (const source of record.editableSources) {
      if (!candidates.get(source?.candidateId)?.retouch || attached.has(source.candidateId)
        || !Number.isSafeInteger(source.addedAt) || source.addedAt <= 0) fail("편집 원본의 리터치 버전 연결이 손상되었습니다.");
      const checked = inspectEditableSource(source);
      if (source.name !== checked.name || source.bytes !== checked.bytes || source.sha256 !== checked.sha256) fail("편집 원본 무결성 확인에 실패했습니다.");
      attached.add(source.candidateId);
    }
  }
  if (record.buildEvidence !== undefined) {
    if (!Array.isArray(record.buildEvidence) || record.buildEvidence.length > 6) fail("Windows 빌드 검증 목록이 손상되었습니다.");
    const ids = new Set();
    for (const evidence of record.buildEvidence) {
      verifyBuildEvidence(record, evidence);
      if (ids.has(evidence.id)) fail("Windows 빌드 검증 ID가 중복되었습니다.");
      ids.add(evidence.id);
    }
  }
  if (record.frameReviews !== undefined) {
    if (!Array.isArray(record.frameReviews) || record.frameReviews.length > 150) fail("프레임 주석 목록이 손상되었습니다.");
    const ids = new Set();
    for (const review of record.frameReviews) {
      const frame = normalizeFrameTarget(record, review);
      if (!/^review-[0-9a-f-]{36}$/.test(review.id) || ids.has(review.id)
        || review.buildGuid !== frame.buildGuid || !validReviewTime(review.at)
        || !reviewAuthor(review.author) || !reviewText(review.notes)) fail("프레임 주석이 손상되었습니다.");
      const invite = review.replySource?.invite;
      if (invite !== undefined && (typeof invite?.id !== "string" || !/^[a-f0-9-]{36}$/.test(invite.id) ||
          typeof invite.label !== "string" || !invite.label.trim() || invite.label.length>60)) fail("초대 출처가 손상됐습니다.");
      if (review.replySource !== undefined && (!/^[0-9a-f]{64}$/.test(review.replySource?.packetKey ?? "") || !reviewAuthor(review.replySource.acceptedBy))) {
        fail("돌려받은 주석의 가져오기 근거가 손상되었습니다.");
      }
      if (review.resolution) validateFrameResolution(record, review.evidenceId, review.resolution, review.at);
      ids.add(review.id);
    }
  }
  if (record.status === "approved" && (!record.approval || record.approval.specHash !== record.specHash || !record.candidates.some(image => image.id === record.approval.candidateId && image.raster.sha256 === record.approval.sha256 && sha(JSON.stringify(image)) === record.approval.candidateHash))) fail("에셋 승인 출처가 손상되었습니다.");
  if (record.generationHistory && (!Array.isArray(record.generationHistory) || record.generationHistory.length > 20)) fail("에셋 생성 이력이 손상되었습니다.");
  if (record.unitySettings !== undefined) {
    if (!Array.isArray(record.unitySettings) || record.unitySettings.length > 30) fail("Unity 설정 기록이 손상되었습니다.");
    for (const item of record.unitySettings) {
      if (!item || !/^[a-f0-9-]{36}$/.test(item.id) || !Number.isSafeInteger(item.at) || item.at <= 0
        || typeof item.workdir !== "string" || typeof item.imagePath !== "string" || !item.imagePath.startsWith("Assets/VisionEngineGenerated/")
        || ![item.sha256, item.beforeMetaHash, item.metaHash].every(value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value))
        || !["ui", "pixel", "texture"].includes(item.profile?.name) || !/^[a-f0-9]{32}$/.test(item.observed?.guid)
        || item.observed?.textureLoaded !== true || typeof item.observed?.spriteLoaded !== "boolean"
        || item.source !== "unity-coplay" || item.status !== "import_settings_verified" || item.sceneApplied !== false) fail("Unity 설정 기록이 손상되었습니다.");
    }
  }
  for (const job of [...(record.generationHistory || []), ...(record.generation ? [record.generation] : [])]) {
    if (!/^[a-f0-9-]{36}$/.test(job.jobId) || !["submitting", "queued", "unknown", "collected", "failed", "abandoned"].includes(job.status)
      || !Number.isSafeInteger(job.port) || job.port < 1024 || job.port > 65535 || !Number.isSafeInteger(job.startedAt)
      || job.requestHash !== sha(JSON.stringify({ settings: job.settings, workflow: job.workflow }))) fail("에셋 생성 요청이 변경되거나 손상되었습니다.");
  }
  return record;
}
export function readAsset(project, id) { return validate(JSON.parse(regular(file(project, id)).toString("utf8")), project, id); }
export function listAssets(project) {
  const root = folder(project);
  return !fs.existsSync(root) ? [] : fs.readdirSync(root).filter(name => /^asset-[a-f0-9-]{36}\.json$/.test(name)).map(name => readAsset(project, name.slice(0, -5))).sort((a, b) => b.updatedAt - a.updatedAt);
}
/** 알림 폴링은 바뀌지 않은 이미지 원본을 반복 해시/역직렬화하지 않는다. */
export function listAssetSummaries(project, selectedId) {
  const root = folder(project);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter(name => /^asset-[a-f0-9-]{36}\.json$/.test(name) && (selectedId === undefined || name === selectedId + ".json")).map(name => {
    const target = path.join(root, name), stat = fs.lstatSync(target, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.size > 32n * 1024n * 1024n) fail("에셋 목록 파일 경로·크기를 확인하세요.");
    const stamp = `${stat.ino}/${stat.size}/${stat.mtimeNs}/${stat.ctimeNs}`, cached = summaryCache.get(target);
    if (cached?.stamp === stamp) return structuredClone(cached.summary);
    const summary = summarizeAsset(readAsset(project, name.slice(0, -5)));
    if (summaryCache.size >= 500) summaryCache.delete(summaryCache.keys().next().value);
    summaryCache.set(target, { stamp, summary });
    return structuredClone(summary);
  }).sort((a, b) => b.updatedAt - a.updatedAt);
}
export function createAsset(project, input) {
  const spec = normalizeAssetSpec(input);
  return locked(project, () => write({ schemaVersion: 1, id: `asset-${crypto.randomUUID()}`, project, revision: 1, status: "draft", spec,
    specHash: sha(JSON.stringify(spec)), references: [], candidates: [], approval: null, createdAt: Date.now(), updatedAt: Date.now(), history: [{ at: Date.now(), action: "created" }] }));
}
function editable(record, revision) {
  if (record.revision !== revision || record.status === "approved") fail("현재 미승인 에셋 기록을 다시 확인하세요.");
}
function provenance(input) {
  if (!["unknown", "user_confirmed", "restricted"].includes(input?.licenseStatus)) fail("라이선스 확인 상태를 선택하세요.");
  const value = { tool: text(input.tool, "제작 도구", 200), model: text(input.model || "", "모델", 200, true), settings: text(input.settings || "", "제작 설정", 4000, true),
    source: text(input.source || "", "출처", 2000, true), licenseStatus: input.licenseStatus, licenseNotes: text(input.licenseNotes || "", "라이선스 근거", 2000, true), verification: "user_provided" };
  if (value.licenseStatus === "user_confirmed" && !value.licenseNotes) fail("사용자가 확인한 라이선스 근거를 적어 주세요.");
  return value;
}
const assetOrigins = ["unknown", "ai_generated", "human_made", "mixed"];
function normalizeRetouch(input, candidates) {
  if (!candidates.has(input?.parentId)) fail("리터치 기준 시안을 선택하세요.");
  return { parentId: input.parentId, artist: text(input.artist, "리터치 담당자", 160),
    notes: text(input.notes, "수정 내용", 2000) };
}
function requestInfo(request) {
  if (request !== undefined && (typeof request?.sha !== "string" || !/^[a-f0-9]{64}$/.test(request.sha)
      || typeof request.brief !== "string" || request.brief.length > 2000)) fail("아트 요청 기록 오류");
  return request ? {artRequest:{sha:request.sha,brief:request.brief}} : {};
}
function checkRevision(record, revision) {
  if (record.revision !== revision) {
    throw Object.assign(new Error("에셋 버전이 변경됐습니다. 최신 에셋 기록을 불러와 변경 내용을 확인하세요."), { code: "ASSET_REVISION_CONFLICT" });
  }
}
function previousApproval(record, candidateId) {
  const boundary = record.history.findLastIndex(event => event.action === "restored_requires_review");
  return record.history.slice(boundary + 1).some(event => event.action === "approved" && event.candidateId === candidateId);
}
function lastReview(record, candidateId) {
  const boundary = record.history.findLastIndex(event => event.action === "restored_requires_review");
  return record.history.slice(boundary + 1).findLast(event =>
    event.candidateId === candidateId && ["retouch_rejected", "approved"].includes(event.action));
}
function inspection(spec, raster) {
  const errors = [];
  if (raster.width !== spec.width || raster.height !== spec.height) errors.push(`크기 불일치: ${raster.width}×${raster.height} / 요청 ${spec.width}×${spec.height}`);
  if (raster.mime !== `image/${spec.format}`) errors.push("파일 형식 불일치");
  if (!raster.visiblePixels) errors.push("모든 픽셀이 투명해 표시할 내용이 없습니다.");
  if (spec.alpha === "transparent" && !raster.transparentPixels) errors.push("실제 투명 픽셀이 없습니다.");
  if (spec.alpha === "clear_pixels" && raster.visiblePixels === raster.width * raster.height) errors.push("완전 투명 픽셀(알파 0)이 없습니다.");
  if (spec.alpha === "opaque" && raster.transparentPixels) errors.push("불투명 조건과 달리 투명 픽셀이 있습니다.");
  return { passed: !errors.length, errors, checkedAt: Date.now(), specHash: sha(JSON.stringify(spec)), sha256: raster.sha256,
    notice: "규격 검사만 수행했습니다. 팔레트·스타일 일관성·내용·권리는 사용자가 참고 이미지와 대조해야 합니다." };
}
export async function addAssetImage(project, id, revision, input) {
  const before = readAsset(project, id);
  const isRetouch = input?.action === "add-retouch";
  if (isRetouch) checkRevision(before, revision); else editable(before, revision);
  if (input?.consent !== true || !["candidate", "reference"].includes(input.kind)) fail("이미지 로컬 보존 동의와 시안/참고 구분이 필요합니다.");
  const origin = provenance(input.provenance);
  if (input.origin !== undefined && !assetOrigins.includes(input.origin)) fail("에셋 제작 방식을 선택하세요.");
  const retouch = isRetouch ? normalizeRetouch(input, new Map(before.candidates.map(image => [image.id, image]))) : null;
  if (retouch && input.kind !== "candidate") fail("리터치본은 시안으로 저장하세요.");
  const raster = await inspectAssetRaster(input.base64);
  if (input.kind === "reference" && raster.bytes > 1024 * 1024) fail("참고 이미지는 1 MiB 이하로 준비하세요.");
  const image = { id: `image-${raster.sha256}`, name: text(input.name, "파일 이름", 160), base64: input.base64, raster, provenance: origin,
    inspection: input.kind === "candidate" ? inspection(before.spec, raster) : null, addedAt: Date.now(),
    ...(retouch ? { retouch, ...requestInfo(input.request) } : {}), ...(input.origin ? { origin: input.origin } : {}) };
  return locked(project, () => {
    const record = readAsset(project, id);
    if (retouch) checkRevision(record, revision); else editable(record, revision);
    const list = input.kind === "candidate" ? record.candidates : record.references;
    const stored = [...record.candidates, ...record.references].find(item => item.id === image.id);
    if (stored) {
      const differences = [];
      if (!list.includes(stored)) differences.push("시안·참고 구분");
      if ((stored.origin ?? "unknown") !== (image.origin ?? "unknown")) differences.push("제작 방식");
      for (const [key, label] of Object.entries({ tool: "제작 도구", model: "모델", settings: "제작 설정", source: "출처", licenseStatus: "사용권 상태", licenseNotes: "사용권 근거" })) {
        if ((stored.provenance[key] ?? "") !== origin[key]) differences.push(label);
      }
      if (differences.length) fail(`같은 파일이 ‘${stored.name}’으로 보존되어 있습니다. 기존 기록과 다른 항목: ${differences.join(", ")}. 입력한 변경 사항은 저장되지 않았습니다.`);
      return { record, duplicate: true };
    }
    if (input.kind === "reference") {
      if (list.length >= 3) fail("참고 이미지는 최대 3개까지 보존합니다.");
    } else {
      const revisions = retouchCount(list);
      if (retouch && revisions >= MAX_RETOUCHES) fail(`리터치본은 최대 ${MAX_RETOUCHES}개까지 보존합니다.`);
      if (!retouch && list.length - revisions >= MAX_ORIGINALS) fail(`원본 시안은 최대 ${MAX_ORIGINALS}개까지 보존합니다.`);
    }
    list.push(image); if (input.kind === "candidate" && !record.approval) record.status = "review";
    record.revision++; record.updatedAt = Date.now(); record.history.push({ at: record.updatedAt, action: "image_added", kind: input.kind, imageId: image.id });
    return { record: write(record), duplicate: false };
  });
}
export async function copyGalleryAsset(project, id, revision, input) {
  if (input?.consent !== true || !Number.isSafeInteger(input.ts) || input.ts <= 0) fail("갤러리 이미지 선택·로컬 복사 동의가 필요합니다.");
  const root = directory(path.join(projectDirectory(project), "art"));
  const bytes = regular(path.join(root, `${input.ts}.png`), 4 * 1024 * 1024);
  const meta = JSON.parse(regular(path.join(root, `${input.ts}.json`), 32 * 1024).toString("utf8"));
  return addAssetImage(project, id, revision, { kind: "candidate", consent: true, base64: bytes.toString("base64"), name: `${input.ts}.png`,
    provenance: { tool: `기존 갤러리 · ${String(meta.provider || "미기록").slice(0, 100)}`, model: "", settings: JSON.stringify({ prompt: meta.prompt, negative: meta.negative }),
      source: `art/${input.ts}.png`, licenseStatus: input.licenseStatus || "unknown", licenseNotes: input.licenseNotes || "" } });
}
function decisionAuthor(input) {
  return input.author === undefined ? {} : { author: reviewAuthor(input.author) };
}
function reviewComparison(record, candidateId, baselineId) {
  if (baselineId === undefined) return {};
  if (baselineId === candidateId || !record.candidates.some(image => image.id === baselineId)) fail("같은 에셋의 다른 비교 기준 시안을 선택하세요.");
  return { comparisonBaselineId: baselineId };
}
export async function approveAsset(project, id, revision, input) {
  const before = readAsset(project, id); checkRevision(before, revision);
  if (before.generation && ["submitting", "unknown", "queued"].includes(before.generation.status)) fail("진행 중인 ComfyUI 작업을 수집하거나 외부 종료를 확인한 뒤 승인하세요.");
  const selected = before.candidates.find(image => image.id === input?.candidateId);
  if (!selected || input.confirmed !== true || input.styleReviewed !== true) fail("시안·참고 스타일·사용 위치를 직접 확인하고 승인하세요.");
  const restoring = input.action === "restore-version";
  const request = selected.artRequest;
  const items = request?.brief.split(/\r\n|[\n\r\u2028\u2029]/).filter(line => line.trim()) ?? [];
  const needsReview = !restoring && items.length > 0;
  const checks = input.requestReview;
  if (needsReview && (checks?.sha !== request.sha || checks.candidateId !== selected.id ||
      !Array.isArray(checks.items) || checks.items.length !== items.length ||
      !items.every((_,i) => checks.items[i] === true) || !input.author?.trim?.()))
    fail("채택하려면 검토자 이름을 적고 이 버전의 수정 요청을 모두 확인하세요.");
  if (restoring && (!previousApproval(before, selected.id) || before.approval?.candidateId === selected.id)) fail("이전에 승인한 다른 버전을 선택하세요.");
  if (!restoring && before.approval && (!selected.retouch || before.approval.candidateId === selected.id)) fail("승인할 새 리터치본을 선택하세요.");
  if (!restoring && lastReview(before, selected.id)?.action === "retouch_rejected") fail("반려된 파일을 기준으로 수정본을 새로 제출하세요.");
  if (!restoring && previousApproval(before, selected.id)) fail("이전에 승인한 버전은 복원으로 선택하세요.");
  const licenseStatus = assetLicense(before, selected).status;
  if (licenseStatus === "restricted" || licenseStatus !== "user_confirmed" && input.acknowledgeLicense !== true) fail("기준본과 수정본의 사용 제한 또는 라이선스 확인 필요 상태를 검토하세요.");
  const raster = await inspectAssetRaster(selected.base64), checked = inspection(before.spec, raster);
  if (!checked.passed) fail(`규격 검사 미통과: ${checked.errors.join(" / ")}`);
  return locked(project, () => {
    const record = readAsset(project, id); checkRevision(record, revision);
    const notes = text(input.notes, restoring ? "복원 이유" : "승인 메모", 2000);
    if (record.approval) record.history.push({ at: Date.now(), action: "approval_superseded", approval: record.approval });
    record.status = "approved"; record.approval = { at: Date.now(), candidateId: selected.id, sha256: raster.sha256, specHash: record.specHash,
      candidateHash: sha(JSON.stringify(selected)), notes, styleReviewed: true, licenseStatus, source: "user" };
    record.revision++; record.updatedAt = Date.now(); record.history.push({ at: record.updatedAt, action: "approved", candidateId: selected.id, notes, restored: restoring,
      ...(needsReview ? {requestReview:{sha:request.sha,count:items.length}} : {}), ...decisionAuthor(input), ...reviewComparison(record, selected.id, input.comparisonBaselineId) });
    return write(record);
  });
}
const MAX_SOURCE_BYTES = 4 * 1024 * 1024;

function inspectEditableSource(input) {
  const name = text(input?.name, "편집 원본 파일 이름", 160);
  if (!/^[^<>:"/\\|?*\x00-\x1f]+\.(psd|obj)$/i.test(name)) fail("PSD 또는 OBJ 편집 원본 파일을 선택하세요.");
  const encoded = input.base64;
  if (typeof encoded !== "string" || encoded.length > Math.ceil(MAX_SOURCE_BYTES / 3) * 4) fail("편집 원본은 4 MiB 이하여야 합니다.");
  const data = Buffer.from(encoded, "base64");
  if (data.length > MAX_SOURCE_BYTES || encoded !== data.toString("base64")) fail("편집 원본의 인코딩 또는 크기를 확인하세요.");
  if (/\.obj$/i.test(name)) {
    let mesh;
    try { mesh = new TextDecoder("utf-8", { fatal: true }).decode(data); }
    catch { fail("OBJ 파일은 UTF-8 텍스트로 저장하세요."); }
    if (mesh.includes("\0") || !/^[ \t]*v[ \t]+[-+.\d]/m.test(mesh) || !/^[ \t]*f[ \t]+-?\d/m.test(mesh)) {
      fail("OBJ 파일에서 메시 정점과 면을 찾을 수 없습니다.");
    }
    return { name, bytes: data.length, sha256: sha(data), base64: encoded };
  }
  if (data.length < 40 || data.toString("ascii", 0, 4) !== "8BPS" || data.readUInt16BE(4) !== 1
    || data.subarray(6, 12).some(byte => byte !== 0)) fail("PSD 파일 헤더를 확인하세요.");
  const channels = data.readUInt16BE(12), height = data.readUInt32BE(14), width = data.readUInt32BE(18);
  if (channels < 1 || channels > 56 || width < 1 || width > 30000 || height < 1 || height > 30000
    || ![1, 8, 16, 32].includes(data.readUInt16BE(22))) fail("PSD 문서의 채널·크기·색 심도를 확인하세요.");
  return { name, bytes: data.length, sha256: sha(data), base64: encoded };
}

export function attachAssetSource(project, id, revision, input) {
  if (input?.consent !== true) fail("편집 원본을 이 프로젝트에 보관하는 데 동의해 주세요.");
  const source = inspectEditableSource(input);
  return locked(project, () => {
    const record = readAsset(project, id);
    checkRevision(record, revision);
    if (!record.candidates.some(image => image.id === input.candidateId && image.retouch)) fail("원본을 연결할 리터치본을 선택하세요.");
    record.editableSources ||= [];
    const existing = record.editableSources.find(entry => entry.candidateId === input.candidateId);
    if (existing) {
      if (existing.sha256 === source.sha256) return { record, duplicate: true };
      fail("이 리터치 버전에는 이미 편집 원본이 있습니다. 새 수정본을 제출해 다른 원본을 연결하세요.");
    }
    record.updatedAt = Date.now();
    record.editableSources.push({ ...source, candidateId: input.candidateId, addedAt: record.updatedAt });
    record.history.push({ action: "editable_source_added", candidateId: input.candidateId, at: record.updatedAt });
    record.revision++;
    return { record: write(record), duplicate: false };
  });
}

export async function addAssetBuildEvidence(project, id, revision, input) {
  const before = readAsset(project, id);
  checkRevision(before, revision);
  const evidence = await prepareBuildEvidence(before, input);
  return locked(project, () => {
    const record = readAsset(project, id);
    checkRevision(record, revision);
    record.buildEvidence ||= [];
    const existing = record.buildEvidence.find(item => item.id === evidence.id);
    if (existing) {
      if (evidence.sceneLabel && evidence.sceneLabel !== existing.sceneLabel) fail("이 캡처는 이미 등록됐습니다. 기존 비교 기록의 장면 이름을 확인하세요.");
      return { record, duplicate: true };
    }
    if (record.buildEvidence.length >= 6) fail("에셋당 Windows 빌드 비교는 최대 6건까지 보관할 수 있습니다.");
    const at = Date.now();
    const entry = { ...evidence, at };
    verifyBuildEvidence(record, entry);
    record.buildEvidence.push(entry);
    record.history.push({ action: "windows_build_evidence_added", candidateId: evidence.candidateIds.B, at });
    record.updatedAt = at;
    record.revision++;
    return { record: write(record), duplicate: false };
  });
}

function normalizeFrameTarget(record, input) {
  const evidence = record.buildEvidence?.find(item => item.id === input?.evidenceId);
  const variant = input?.variant;
  if (!evidence || (variant !== "A" && variant !== "B")) fail("주석을 연결할 빌드 화면을 선택하세요.");
  const frameHash = evidence.report.runs["Run-" + variant].screenshotSha256;
  if (input.frameHash !== frameHash) fail("캡처가 일치하지 않습니다. 빌드 화면을 다시 여세요.");
  const { x, y } = input;
  if (![x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) fail("화면 안에서 주석 위치를 선택하세요.");
  return { evidenceId: evidence.id, variant, frameHash, buildGuid: evidence.report.builds[variant].BuildGUID, x, y };
}

function validReviewTime(value) { return Number.isSafeInteger(value) && value > 0; }
function reviewAuthor(value) { return text(value, "검토자 이름", 80); }
function reviewText(value) { return text(value, "검토 메모", 1200); }

function validateFrameResolution(record, reviewedEvidence, resolution, startedAt) {
  if (!validReviewTime(resolution.at) || resolution.at < startedAt || !reviewAuthor(resolution.author) || !reviewText(resolution.notes)) fail("주석 처리 기록이 올바르지 않습니다.");
  const compareAt = record.buildEvidence.findIndex(item => item.id === reviewedEvidence);
  if (resolution.followUpEvidenceId != null && record.buildEvidence.findIndex(item => item.id === resolution.followUpEvidenceId) <= compareAt)
    fail("해당 주석 이후에 등록한 빌드 비교를 선택하세요.");
}

/** 다른 의견과 동시에 제출해도 선택한 프레임에서 독립적으로 보존한다. */
export function addAssetFrameReview(project, id, input) {
  return locked(project, () => {
    const record = readAsset(project, id);
    return appendFrameReviews(record, pendingFrameReviews(record, [normalizeFrameReview(record, input)]));
  });
}

function normalizeFrameReview(record, input) {
  const target = normalizeFrameTarget(record, input);
  if (typeof input.requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(input.requestId)) fail("주석 요청 ID를 확인하세요.");
  return { id: "review-" + input.requestId, ...target, author: reviewAuthor(input.author), notes: reviewText(input.notes) };
}

function pendingFrameReviews(record, reviews, packetKey) {
  const known = new Map((record.frameReviews ?? []).map(item => [item.id, item]));
  const pending = reviews.filter(review => {
    const previous = known.get(review.id);
    if (!previous) return true;
    if (previous.replySource?.packetKey !== packetKey || Object.keys(review).some(key => previous[key] !== review[key])) {
      fail("같은 요청 ID로 저장할 내용이 달라졌습니다.");
    }
    return false;
  });
  if (known.size + pending.length > 150) fail("에셋당 프레임 주석은 최대 150건까지 보관합니다.");
  return pending;
}

function appendFrameReviews(record, reviews, replySource) {
  if (!reviews.length) return { record, duplicate: true };
  const at = Date.now();
  record.frameReviews ||= [];
  for (const review of reviews) {
    record.frameReviews.push({ ...review, at, ...(replySource ? { replySource } : {}) });
    record.history.push({ action: "frame_review_added", reviewId: review.id, evidenceId: review.evidenceId, at });
  }
  record.updatedAt = at;
  record.revision++;
  return { record: write(record), duplicate: false };
}

function checkFrameReply(record, input) {
  const packet = input?.reply;
  if (packet?.kind !== "ve-frame-review" || packet.schema !== 1 || !Array.isArray(packet.items)
    || packet.items.length < 1 || packet.items.length > FRAME_REPLY_PINS || packet.evidenceId !== input.evidenceId) {
    fail("현재 빌드 비교에 돌아온 답장 JSON을 선택하세요.");
  }
  const evidence = record.buildEvidence?.find(item => item.id === packet.evidenceId);
  if (!evidence || packet.packetKey !== reviewPacketKey(record, evidence)) fail("답장의 프로젝트 또는 A/B 캡처가 일치하지 않습니다.");
  const reviews = packet.items.map(item => normalizeFrameReview(record, { ...item, evidenceId: evidence.id }));
  if (new Set(reviews.map(item => item.id)).size !== reviews.length) fail("답장 파일의 주석 ID가 중복됩니다.");
  const pending = pendingFrameReviews(record, reviews, packet.packetKey);
  return { reviews, pending, packetKey: packet.packetKey, previewKey: sha(JSON.stringify([packet.packetKey, reviews])) };
}

// 대장과 별도로 저장한다. 의견 수신은 버전 변경이나 승인에 해당하지 않는다.
export const inboxName = (project,id,evidenceId) => sha(JSON.stringify([project,id,evidenceId])) + ".json";

export function frameAccessHistory(project, id, evidenceId, change) {
  const access = () => {
    const dir = path.join(projectDirectory(project), "frame-access");
    if (!fs.existsSync(dir)) {
      if (!change) return [];
      fs.mkdirSync(dir);
    }
    // 프로젝트 복원 시에도 같은 빌드의 이력만 읽는다. 이 파일로 권한을 부여하지 않는다.
    const target = path.join(directory(dir), sha(JSON.stringify([id,evidenceId])) + ".json");
    const rows = fs.existsSync(target) ? JSON.parse(regular(target,256*1024)) : [];
    if (!Array.isArray(rows) || rows.length > 200 || rows.some(row =>
      !row || typeof row.inviteId !== "string" || !/^[0-9a-f-]{36}$/.test(row.inviteId) ||
      typeof row.label !== "string" || row.label.length > 60 || !["view","review"].includes(row.permission) ||
      !Number.isSafeInteger(row.createdAt) || !Number.isSafeInteger(row.expiresAt) ||
      (row.revokedAt != null && !Number.isSafeInteger(row.revokedAt))))
      fail("초대 이력을 읽을 수 없습니다. 프로젝트 백업을 확인하세요.");
    if (!change) return rows;
    const next = change(rows);
    const tmp = target + "." + crypto.randomUUID() + ".tmp";
    const fd = fs.openSync(tmp,"wx",0o600);
    try {
      try { fs.writeFileSync(fd,JSON.stringify(next)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp,target);
    } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    return next;
  };
  return change ? locked(project,access) : access();
}

export function restoreFrameInbox(data, asset, evidence, sourceProject) {
  if (data.length > 10 * 1024 * 1024) fail("검토 수신함 크기 초과");
  const rows = JSON.parse(data.toString("utf8"));
  if (!Array.isArray(rows) || rows.length > 64 || new Set(rows.map(row => row?.inviteId)).size !== rows.length)
    fail("검토 수신함 목록 오류");
  const source = {...asset,project:sourceProject,frameReviews:[]};
  return rows.map(row => {
    const {inviteId,label,receivedAt,reply} = row;
    if (typeof inviteId !== "string" || !/^[a-f0-9-]{36}$/.test(inviteId) || typeof label !== "string" ||
        !label.trim() || label.length > 60 || !Number.isSafeInteger(receivedAt) || receivedAt <= 0 ||
        !reply || Buffer.byteLength(JSON.stringify(reply)) > 128 * 1024) fail("검토 답장 정보 오류");
    const {reviews} = checkFrameReply(source,{evidenceId:evidence.id,reply});
    const imported = reviews.every(review => asset.frameReviews?.some(previous =>
      previous.replySource && Object.keys(review).every(key => previous[key] === review[key])));
    return {inviteId,label,receivedAt,restoredFrom:sourceProject,imported,
      reply:{...reply,packetKey:reviewPacketKey(asset,evidence)}};
  });
}

export function frameInbox(project, id, evidenceId, change) {
  const access = () => {
    const dir = path.join(projectDirectory(project), "frame-inbox");
    if (!fs.existsSync(dir)) {
      if (!change) return [];
      fs.mkdirSync(dir);
    }
    const target = path.join(directory(dir), inboxName(project,id,evidenceId));
    const saved = fs.existsSync(target) ? JSON.parse(regular(target, 10 * 1024 * 1024)) : [];
    if (!Array.isArray(saved) || saved.length > 64 || saved.some(row =>
      typeof row?.inviteId !== "string" || typeof row.label !== "string" || row.reply?.evidenceId !== evidenceId))
      fail("검토 수신함이 손상됐습니다. 원본 파일을 확인하세요.");
    if (!change) return saved;
    const next = change(saved);
    const bytes = JSON.stringify(next);
    if (next.length > 64 || Buffer.byteLength(bytes) > 10 * 1024 * 1024) fail("검토 수신함이 가득 찼습니다.");
    const tmp = target + "." + crypto.randomUUID() + ".tmp";
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, target);
    } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    return next;
  };
  return change ? locked(project, access) : access();
}

function checkInviteReply(project, id, input, prepared) {
  if (input.inviteId === undefined) return {};
  const saved = frameInbox(project, id, input.evidenceId).find(row => row.inviteId === input.inviteId);
  if (!saved || !/^[a-f0-9-]{36}$/.test(saved.inviteId) || !saved.label.trim() || saved.label.length > 60 ||
      JSON.stringify(saved.reply) !== JSON.stringify(input.reply))
    fail("초대와 수신한 답장이 다릅니다. 수신함에서 다시 열어 주세요.");
  const invite = { id: saved.inviteId, label: saved.label };
  prepared.previewKey = sha(JSON.stringify([prepared.previewKey, invite]));
  return { invite };
}

export function previewAssetFrameReply(project, id, input) {
  const prepared = checkFrameReply(readAsset(project, id), input);
  checkInviteReply(project, id, input, prepared);
  const newIds = new Set(prepared.pending.map(item => item.id));
  return { previewKey: prepared.previewKey, reviews: prepared.reviews.map(item => ({ ...item, duplicate: !newIds.has(item.id) })) };
}

export function importAssetFrameReply(project, id, input) {
  return locked(project, () => {
    const record = readAsset(project, id);
    const prepared = checkFrameReply(record, input);
    const provenance = checkInviteReply(project, id, input, prepared);
    if (input?.previewKey !== prepared.previewKey) fail("같은 답장 파일을 미리 본 뒤 가져오세요.");
    return appendFrameReviews(record, prepared.pending, { ...provenance, packetKey: prepared.packetKey, acceptedBy: reviewAuthor(input.acceptedBy) });
  });
}

export function resolveAssetFrameReview(project, id, input) {
  return locked(project, () => {
    const record = readAsset(project, id);
    const review = record.frameReviews?.find(item => item.id === input?.reviewId);
    if (!review || review.evidenceId !== input.evidenceId) fail("처리할 프레임 주석을 다시 선택하세요.");
    const resolution = { author: reviewAuthor(input.author), notes: reviewText(input.notes), followUpEvidenceId: input.followUpEvidenceId || null };
    if (review.resolution) {
      if (Object.keys(resolution).some(key => review.resolution[key] !== resolution[key])) fail("다른 검토자가 이미 처리했습니다. 주석을 다시 읽어 주세요.");
      return { record, duplicate: true };
    }
    const at = Date.now();
    validateFrameResolution(record, review.evidenceId, { ...resolution, at }, review.at);
    review.resolution = { ...resolution, at };
    record.history.push({ action: "frame_review_resolved", reviewId: review.id, evidenceId: review.evidenceId, at });
    record.updatedAt = at;
    record.revision++;
    return { record: write(record), duplicate: false };
  });
}

export function rejectAssetRetouch(project, id, revision, input) {
  return locked(project, () => {
    const record = readAsset(project, id); checkRevision(record, revision);
    const candidateId = input?.candidateId;
    if (!record.candidates.some(image => image.id === candidateId && image.retouch)
      || lastReview(record, candidateId)) {
      fail("아직 검토 중인 리터치본을 선택하세요.");
    }
    const notes = text(input.notes, "반려 이유", 2000);
    record.revision++; record.updatedAt = Date.now();
    record.history.push({ at: record.updatedAt, action: "retouch_rejected", candidateId, notes, ...decisionAuthor(input), ...reviewComparison(record, candidateId, input.comparisonBaselineId) });
    return write(record);
  });
}
function commentNotes(value, source) {
  return source === "local_ai" ? text(value, "로컬 AI 검토 의견", 16000) : reviewText(value);
}

export function addRetouchComment(project, id, revision, input) {
  return locked(project, () => {
    const record = readAsset(project, id);
    const candidate = record.candidates.find(image => image.id === input.candidateId);
    if (!candidate) fail("의견을 남길 시안 버전을 확인하세요.");
    if (!["team", "ai", "local_ai"].includes(input.source)) fail("의견 출처를 선택하세요.");
    const author = reviewAuthor(input.author), notes = commentNotes(input.notes, input.source);
    if (input.requestId !== undefined) {
      if (typeof input.requestId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.requestId)) fail("의견 저장 요청 ID가 올바르지 않습니다.");
      const saved = record.history.find(event => ["source_comment", "retouch_comment"].includes(event.action) && event.requestId === input.requestId);
      if (saved) {
        if (saved.candidateId !== input.candidateId || saved.source !== input.source || saved.author !== author || saved.notes !== notes) fail("이미 사용한 의견 요청 ID입니다.");
        return record;
      }
    }
    checkRevision(record, revision);
    const at = Date.now();
    record.history.push({ at, action: candidate.retouch ? "retouch_comment" : "source_comment", candidateId: input.candidateId, source: input.source,
      author, notes, ...(input.requestId ? { requestId: input.requestId } : {}) });
    record.updatedAt = at;
    record.revision++;
    return write(record);
  });
}

function meshProvenance(value) {
  if (value === undefined) return undefined;
  if (!value || !["unknown", "ai_generated", "mixed", "human_made"].includes(value.origin) ||
      !["unknown", "restricted", "user_confirmed"].includes(value.license)) fail("OBJ 제작 경위와 사용권을 확인하세요.");
  const notes = text(value.notes, "OBJ 출처·사용권 근거", 1200, value.license === "unknown" && value.origin === "unknown");
  return { origin: value.origin, license: value.license, notes };
}

export function reviewAssetMesh(project, id, revision, input) {
  return locked(project, () => {
    const record = readAsset(project, id);
    checkRevision(record, revision);
    const file = record.editableSources?.find(source => source.candidateId === input.candidateId);
    if (!file?.name.toLowerCase().endsWith(".obj") || file.sha256 !== input.meshHash) fail("검토한 OBJ 파일을 다시 확인하세요.");
    if (!["approved", "rejected"].includes(input.decision)) fail("메시 검토 결정을 확인하세요.");
    const at = Date.now();
    record.history.push({ at, action: "mesh_review", candidateId: file.candidateId, meshHash: file.sha256,
      meshProvenance: meshProvenance(input.meshProvenance), decision: input.decision, author: reviewAuthor(input.author), notes: reviewText(input.notes) });
    record.updatedAt = at;
    record.revision++;
    return write(record);
  });
}

export function rebindRestoredAsset(input, sourceProject, targetProject) {
  const record = validate(structuredClone(input), sourceProject, input.id);
  delete record.prefabTarget;
  record.project = targetProject; record.approval = null; record.status = record.candidates.length ? "review" : "draft"; record.revision++; record.updatedAt = Date.now();
  if (record.generation && ["submitting", "unknown", "queued"].includes(record.generation.status)) record.generation = { ...record.generation, status: "abandoned", notice: "백업 복원으로 연결 해제. 이전 ComfyUI 큐는 변경하지 않았습니다." };
  record.history.push({ at: record.updatedAt, action: "restored_requires_review",
    ...(input.approval ? { candidateId: input.approval.candidateId } : {}) }); return record;
}

export function recordAssetTransfer(project, id, revision, transfer) {
  return locked(project, () => {
    const record = readAsset(project, id);
    if (record.revision !== revision || record.status !== "approved" || transfer.sha256 !== record.approval.sha256) fail("에셋 승인 버전이 변경되어 가져오기 기록을 저장하지 못했습니다. 대상 파일을 확인하세요.");
    record.transfers ||= [];
    const previous = record.transfers.at(-1);
    if (previous?.workdir === transfer.workdir && previous.imagePath === transfer.imagePath &&
      previous.sha256 === transfer.sha256 && previous.candidateId === transfer.candidateId) return record;
    record.transfers.push(transfer); record.revision++; record.updatedAt = Date.now();
    record.history.push({ at: record.updatedAt, action: "unity_files_copied", workdir: transfer.workdir, imagePath: transfer.imagePath });
    return write(record);
  });
}

export function updateAssetGeneration(project, id, revision, change) {
  return locked(project, () => {
    const record = readAsset(project, id); editable(record, revision);
    record.generation = change(record.generation || null, record);
    record.revision++; record.updatedAt = Date.now();
    record.history.push({ at: record.updatedAt, action: "comfy_generation", jobId: record.generation.jobId, status: record.generation.status });
    return write(record);
  });
}

export function recordAssetUnitySettings(project, id, revision, evidence) {
  return locked(project, () => {
    const record = readAsset(project, id);
    if (record.revision !== revision || record.status !== "approved" || evidence.sha256 !== record.approval.sha256) fail("승인 상태가 바뀌어 Unity 설정 증거를 저장하지 못했습니다. 다시 조회하세요.");
    record.unitySettings ||= [];
    record.unitySettings.push(evidence);
    if (record.unitySettings.length > 30) record.unitySettings.shift();
    record.revision++; record.updatedAt = Date.now();
    record.history.push({ at: record.updatedAt, action: "unity_import_settings_verified", evidenceId: evidence.id });
    return write(record);
  });
}

export function recordPrefabTarget(project, id, revision, target) {
  return locked(project, () => {
    const record = readAsset(project, id);
    if (record.revision !== revision || record.status !== "approved") fail("승인본이 변경되었습니다. 대상을 다시 확인하세요.");
    if (["prepared", "applied"].includes(record.prefabTarget?.stage)) fail("현재 프리팹을 원복한 뒤 대상을 변경하세요.");
    record.prefabTarget = { ...target, candidateId: record.approval.candidateId, at: Date.now() };
    record.updatedAt = record.prefabTarget.at;
    record.revision++;
    record.history.push({ at: record.updatedAt, action: "unity_prefab_selected", ...target, candidateId: record.approval.candidateId });
    return write(record);
  });
}

export function checkpointPrefabSwap(project, id, revision, change, verification) {
  return locked(project, () => {
    const record = readAsset(project, id);
    if (record.revision !== revision || (change.stage !== "restored" && record.status !== "approved") || !record.prefabTarget)
      fail("승인본이나 프리팹 선택이 바뀌었습니다. 다시 확인하세요.");
    Object.assign(record.prefabTarget, change);
    record.updatedAt = Date.now();
    record.revision++;
    record.history.push({ ...record.prefabTarget, action: "unity_prefab_" + change.stage, at: record.updatedAt, ...(verification && { verification }) });
    return write(record);
  });
}
