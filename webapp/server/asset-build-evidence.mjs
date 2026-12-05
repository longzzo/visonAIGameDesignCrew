import crypto from "node:crypto";
import { imageHeader, inspectAssetRaster } from "./handoff-image.mjs";

const FRAME_LIMIT = 1024 * 1024;
const runKeys = ["Run-A", "Run-B", "Run-Restore-A"];
const variants = ["A", "B"];
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

function requireEvidence(condition, message) {
  if (!condition) throw new Error(message);
}

const sha256 = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const guid = value => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;

function normalizeReport(report, record, candidateIds) {
  requireEvidence(report?.assetId === record.id && positive(report.sourceRevision) && report.sourceRevision <= record.revision,
    "빌드 보고서의 에셋 ID와 기록 버전을 확인하세요.");
  const baseline = record.candidates.find(image => image.id === candidateIds?.A);
  const retouch = record.candidates.find(image => image.id === candidateIds?.B);
  const earlierApproved = baseline && record.candidates.indexOf(baseline) < record.candidates.indexOf(retouch)
    && record.history?.some(event => event.action === "approved" && event.candidateId === baseline.id);
  requireEvidence(baseline && retouch?.retouch && (retouch.retouch.parentId === baseline.id || earlierApproved),
    "리터치의 직접 기준본 또는 같은 에셋의 이전 승인 시안을 선택하세요.");
  const candidates = { A: baseline, B: retouch };
  const builds = {};
  for (const key of variants) {
    const build = report.builds?.[key];
    requireEvidence(build?.Variant === key && build.InputSHA256 === candidates[key].raster.sha256
      && guid(build.AssetGUID) && guid(build.BuildGUID) && sha256(build.PlayerDataSHA256)
      && typeof build.Unity === "string" && /^\d{1,6}\.\d{1,3}\.\d{1,4}[abfp]\d{1,3}$/.test(build.Unity),
    key + " 빌드의 이미지 해시, GUID, Unity 버전 또는 플레이어 데이터 해시가 맞지 않습니다.");
    builds[key] = { Variant: key, InputSHA256: build.InputSHA256, AssetGUID: build.AssetGUID, BuildGUID: build.BuildGUID,
      Unity: build.Unity, PlayerDataSHA256: build.PlayerDataSHA256 };
  }
  requireEvidence(builds.A.BuildGUID !== builds.B.BuildGUID && builds.A.PlayerDataSHA256 !== builds.B.PlayerDataSHA256
    && builds.A.Unity === builds.B.Unity, "같은 Unity 버전의 서로 다른 Windows 플레이어 데이터를 가져오세요.");
  const runs = {};
  for (const key of runKeys) {
    const variant = key === "Run-B" ? "B" : "A";
    const run = report.runs?.[key];
    const build = builds[variant];
    requireEvidence(run?.variant === variant && run.assetId === record.id && run.inputSha256 === build.InputSHA256
      && run.unityVersion === build.Unity && sha256(run.screenshotSha256), key + " 실행 기록과 빌드가 일치하지 않습니다.");
    for (const field of ["buildGuid", "BuildGUID"]) {
      if (Object.hasOwn(run, field)) requireEvidence(run[field] === build.BuildGUID,
        key + " 실행 기록의 빌드 GUID가 보고서와 다릅니다.");
    }
    runs[key] = { variant, assetId: record.id, inputSha256: build.InputSHA256,
      unityVersion: build.Unity, screenshotSha256: run.screenshotSha256 };
    for (const field of ["observedParticles", "meshVertices", "spriteWidth", "spriteHeight"]) {
      if (!Object.hasOwn(run, field)) continue;
      requireEvidence(Number.isSafeInteger(run[field]) && run[field] >= 0, key + " 실행 측정값을 확인하세요: " + field);
      runs[key][field] = run[field];
    }
    if (Object.hasOwn(run, "warningTick") || Object.hasOwn(run, "burstTick")) {
      requireEvidence(Number.isSafeInteger(run.warningTick) && run.warningTick >= 0
        && Number.isSafeInteger(run.burstTick) && run.burstTick > run.warningTick,
      key + " 공격 예고와 발동 틱의 순서를 확인하세요.");
      runs[key].warningTick = run.warningTick;
      runs[key].burstTick = run.burstTick;
    }
  }
  requireEvidence(runs["Run-A"].screenshotSha256 !== runs["Run-B"].screenshotSha256
    && runs["Run-A"].screenshotSha256 === runs["Run-Restore-A"].screenshotSha256,
  "A/B 프레임이 서로 다르고 A 재실행 프레임이 처음 A와 일치해야 합니다.");
  return { assetId: record.id, sourceRevision: report.sourceRevision, builds, runs };
}

function checkedFrame(base64, expectedHash) {
  requireEvidence(typeof base64 === "string" && base64.length <= Math.ceil(FRAME_LIMIT / 3) * 4, "캡처 PNG는 각각 1 MiB까지 보관할 수 있습니다.");
  const bytes = Buffer.from(base64, "base64");
  requireEvidence(bytes.length <= FRAME_LIMIT && bytes.toString("base64") === base64 && sha(bytes) === expectedHash,
    "캡처 파일의 SHA-256이 빌드 보고서와 일치하지 않습니다.");
  const head = imageHeader(bytes);
  requireEvidence(head.mime === "image/png", "캡처는 PNG 형식이어야 합니다.");
  return head;
}

export async function prepareBuildEvidence(record, input) {
  requireEvidence(input?.consent === true, "보고서와 캡처를 프로젝트에 보관하는 데 동의해 주세요.");
  const report = normalizeReport(input.report, record, input.candidateIds);
  const frames = { A: input.frames?.A, B: input.frames?.B };
  for (const key of variants) {
    checkedFrame(frames[key], report.runs["Run-" + key].screenshotSha256);
    const raster = await inspectAssetRaster(frames[key]);
    requireEvidence(raster.visiblePixels > 0, "프레임에 보이는 픽셀이 없습니다.");
  }
  requireEvidence(frames.A === input.frames?.restored, "A 재실행 캡처가 처음 A와 일치하지 않습니다.");
  const candidateIds = { A: input.candidateIds.A, B: input.candidateIds.B };
  const id = sha(JSON.stringify({ candidateIds, report }));
  const sceneLabel = input.sceneLabel ?? "";
  requireEvidence(typeof sceneLabel === "string" && sceneLabel.length <= 100 && !/[\r\n\t]/.test(sceneLabel), "캡처 장면 이름은 한 줄로 100자 이내로 입력하세요.");
  return { id, candidateIds, report, frames, ...(sceneLabel.trim() && { sceneLabel: sceneLabel.trim() }) };
}

export function verifyBuildEvidence(record, evidence) {
  requireEvidence(positive(evidence?.at), "Windows 빌드 검증 시각이 손상되었습니다.");
  const report = normalizeReport(evidence.report, record, evidence.candidateIds);
  const candidateIds = { A: evidence.candidateIds.A, B: evidence.candidateIds.B };
  requireEvidence(evidence.id === sha(JSON.stringify({ candidateIds, report })) && JSON.stringify(report) === JSON.stringify(evidence.report),
    "Windows 빌드 검증 보고서가 변경되거나 손상되었습니다.");
  const a = checkedFrame(evidence.frames?.A, report.runs["Run-A"].screenshotSha256);
  const b = checkedFrame(evidence.frames?.B, report.runs["Run-B"].screenshotSha256);
  requireEvidence(a.width === b.width && a.height === b.height, "같은 해상도의 Windows 캡처를 가져오세요.");
}
