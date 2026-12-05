import type { AssetImage, AssetRecord } from "../server/asset-store.mjs";

export const originLabels = { unknown: "미확인", ai_generated: "AI 생성", human_made: "사람 직접 제작", mixed: "AI와 사람 공동 작업" };

export const lineageLabels = { ai: "AI 사용 기록 있음", human: "전 단계 사람 제작 기록", unknown: "제작 경로 확인 필요" };

export function traceAssetVersions(record: Pick<AssetRecord, "candidates">, image: AssetImage) {
  const versions: AssetImage[] = [];
  let current: AssetImage | undefined = image;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    versions.push(current);
    seen.add(current.id);
    const parentId: string | undefined = current.retouch?.parentId;
    if (!current.retouch) return { versions: versions.reverse(), complete: true };
    current = record.candidates.find(candidate => candidate.id === parentId);
  }
  return { versions: versions.reverse(), complete: false };
}

export function assetLineage(record: Pick<AssetRecord, "candidates">, image: AssetImage): { status: keyof typeof lineageLabels; aiSource?: AssetImage } {
  const { versions, complete } = traceAssetVersions(record, image);
  const aiSource = versions.slice().reverse().find(version => version.origin === "ai_generated" || version.origin === "mixed");
  if (aiSource) return { status: "ai", aiSource };
  return { status: complete && versions.every(version => version.origin === "human_made") ? "human" : "unknown" };
}

export function recordedAiSource(record: Pick<AssetRecord, "candidates">, image: AssetImage) {
  return assetLineage(record, image).aiSource;
}
