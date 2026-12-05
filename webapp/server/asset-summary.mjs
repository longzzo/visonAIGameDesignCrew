import { pendingRestoreEvent } from "../shared/asset-restore-review.ts";
import { meshReworkRequests } from "../shared/mesh-rework.ts";
import { assetLineage } from "../shared/asset-origin.ts";
import { assetLicense } from "../shared/asset-license.ts";
/** 이미지 원본·프롬프트 없이 결과 목록에 필요한 저장 상태만 전달한다. */
export function summarizeAsset(record) {
  const settings = record.unitySettings?.at(-1);
  const licenseCounts = { restricted: 0, unknown: 0, user_confirmed: 0 };
  const lineageCounts = { ai: 0, human: 0, unknown: 0 };
  const restore = pendingRestoreEvent(record);
  const needsRestoreReview = Boolean(restore);
  const comments = new Map();
  const decisionAuthors = new Map();
  for (const event of record.history ?? []) {
    if (["source_comment", "retouch_comment"].includes(event.action)) comments.set(event.candidateId, (comments.get(event.candidateId) ?? 0) + 1);
    if ((event.action === "approved" || event.action === "retouch_rejected") && typeof event.author === "string" && event.author.trim()) {
      const authors = decisionAuthors.get(event.candidateId) ?? new Set();
      authors.add(event.author.trim());
      decisionAuthors.set(event.candidateId, authors);
    }
  }
  const failedInspections = record.candidates.flatMap((image, index) => {
    if (image.inspection?.passed !== false) return [];
    const revisions = record.candidates.flatMap((child, i) => child.retouch?.parentId === image.id
      ? [{ id: child.id, version: i + 1, name: child.name, passed: child.inspection?.passed ?? null }] : []);
    return [{ id: image.id, version: index + 1, name: image.name, errors: image.inspection.errors ?? [], revisions }];
  });
  const commentedVersions = record.candidates.flatMap((image, index) => comments.has(image.id)
    ? [{ id: image.id, version: index + 1, count: comments.get(image.id) }] : []);
  const meshDecisions = new Map();
  for (const event of record.history ?? []) {
    if (event.action === "restored_requires_review") meshDecisions.clear();
    if (event.action === "mesh_review") meshDecisions.set(event.candidateId, event);
  }
  const versions = new Map(record.candidates.map((image, index) => [image.id, index + 1]));
  const approved = record.approval && record.candidates.find(image => image.id === record.approval.candidateId);
  const lineage = approved && assetLineage(record, approved);
  const license = approved && assetLicense(record, approved);
  const basis = license?.source;
  const approvedImage = approved ? { id: approved.id, version: versions.get(approved.id), name: approved.name,
    lineage: lineage.status, aiSourceVersion: lineage.aiSource && versions.get(lineage.aiSource.id),
    license: license.status, licenseBasis: basis ? { id: basis.id, version: versions.get(basis.id), name: basis.name } : null } : null;
  const transfer = record.transfers?.at(-1);
  const transferred = transfer && record.candidates.find(image => image.id === transfer.candidateId);
  const transferredImage = transferred ? { id: transferred.id, version: versions.get(transferred.id), name: transferred.name } : null;
  const requests = meshReworkRequests(record);
  const followUps = new Map();
  const pendingMeshes = [], rejectedMeshes = [], meshRights = [];
  for (const source of record.editableSources ?? []) {
    if (!/\.obj$/i.test(source.name) || !versions.has(source.candidateId)) continue;
    const item = { id: source.candidateId, version: versions.get(source.candidateId), name: source.name };
    const latest = meshDecisions.get(source.candidateId);
    const license = latest?.meshHash === source.sha256 ? latest.meshProvenance?.license : undefined;
    meshRights.push({ ...item, license: license ?? "unknown" });
    const request = requests.get(item.id);
    if (request) {
      const related = followUps.get(request) ?? [];
      related.push({ ...item, status: latest?.meshHash === source.sha256 ? latest.decision : "pending" });
      followUps.set(request, related);
    }
    if (!latest || latest.meshHash !== source.sha256) pendingMeshes.push(item);
    else if (latest.decision === "rejected") rejectedMeshes.push({ ...item, reviewer: latest.author, reason: latest.notes });
  }
  for (const item of rejectedMeshes) item.followUps = followUps.get(meshDecisions.get(item.id)) ?? [];
  const images = record.candidates.map((candidate, index) => {
    const { id, name, retouch } = candidate;
    const rights = assetLicense(record, candidate);
    licenseCounts[rights.status]++;
    lineageCounts[assetLineage(record, candidate).status]++;
    return { id, name, version: index + 1, license: rights.status, licenseBasisId: rights.source?.id ?? null,
      ...(retouch?.artist && { artist: retouch.artist }), ...(decisionAuthors.has(id) && { reviewers: [...decisionAuthors.get(id)] }) };
  });
  return { images, restoreCandidateId: restore?.candidateId, aiLineageCount: lineageCounts.ai, lineageCounts, pendingMeshes, rejectedMeshes, meshRights, failedInspections, commentedVersions, needsRestoreReview, licenseCounts, id: record.id, project: record.project, revision: record.revision, title: record.spec.title,
    status: record.status, approvedImage, updatedAt: record.updatedAt, candidates: record.candidates.length,
    generation: record.generation ? { id: record.generation.jobId, status: record.generation.status } : null,
    buildEvidenceCount: record.buildEvidence?.length || 0,
    transferredImage, transferAt: transfer?.at || null,
    settingsId: settings?.id || null, settingsAt: settings?.at || null };
}
