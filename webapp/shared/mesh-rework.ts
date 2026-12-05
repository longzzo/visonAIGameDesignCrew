import type { AssetEditableSource, AssetHistoryEntry, AssetRecord } from "../server/asset-store.mjs";

export function currentMeshReview(record: AssetRecord, source: AssetEditableSource) {
  const latest = [...(record.history ?? [])].reverse().find(event => event.action === "restored_requires_review" ||
    (event.action === "mesh_review" && event.candidateId === source.candidateId));
  return latest?.action === "mesh_review" && latest.meshHash === source.sha256 ? latest : undefined;
}

/** 이미지 제출 시점에 실제로 열려 있던 기준 OBJ의 반려 결정을 찾는다. */
export function meshReworkRequests(record: AssetRecord) {
  const candidates = new Map(record.candidates.map(image => [image.id, image]));
  const sources = new Map((record.editableSources ?? []).map(source => [source.candidateId, source]));
  const decisions = new Map<string, AssetHistoryEntry>();
  const requests = new Map<string, AssetHistoryEntry>();
  for (const event of record.history ?? []) {
    if (event.action === "restored_requires_review") decisions.clear();
    if (event.action === "mesh_review" && event.candidateId) decisions.set(event.candidateId, event);
    if (event.action !== "image_added" || !event.imageId) continue;
    const parentId = candidates.get(event.imageId)?.retouch?.parentId;
    if (!parentId) continue;
    const decision = decisions.get(parentId);
    const child = sources.get(event.imageId);
    if (decision?.decision === "rejected" && decision.meshHash === sources.get(parentId)?.sha256 &&
        child?.name.toLowerCase().endsWith(".obj") && child.sha256 !== decision.meshHash)
      requests.set(event.imageId, decision);
  }
  return requests;
}
