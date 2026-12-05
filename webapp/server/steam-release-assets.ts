import type { AssetImage, AssetRecord } from "./asset-store.mjs";
import type { BuildAssetInventory, PackedAsset } from "../shared/build-workers.ts";
import type { SteamAssetRow, SteamAssetVersion, SteamAssets } from "../shared/steam-release.ts";
import { fileLicenseStatus } from "../shared/asset-license.ts";
import { currentMeshReview } from "../shared/mesh-rework.ts";

export const MISSING_STEAM_ASSETS: SteamAssets = { state: "missing", rows: [] };

type Entry = { record: AssetRecord; image: AssetImage; mesh?: NonNullable<AssetRecord["editableSources"]>[number] };

function versionOf(image: AssetImage): SteamAssetVersion {
  return { name: image.name, sha256: image.raster.sha256, origin: image.origin ?? "unknown",
    artist: image.retouch?.artist, license: fileLicenseStatus(image.provenance.licenseStatus), licenseNotes: image.provenance.licenseNotes };
}

function assembleRow(packed: PackedAsset, byHash: Map<string, Entry[]>): SteamAssetRow {
  const managed = /(?:^|\/)(asset-[a-f0-9-]{36})-([a-f0-9]{12})(?:-mesh-([a-f0-9]{12})-(\d+))?\/[^/]+$/i.exec(packed.path);
  const isMesh = /\.obj$/i.test(packed.path);
  const entries = (byHash.get(packed.sha256) ?? []).filter(({ record, image, mesh }) => {
    if (!!mesh !== isMesh) return false;
    if (!managed) return true;
    if (record.id !== managed[1] || !image.raster.sha256.startsWith(managed[2])) return false;
    return !mesh || (!!managed[3] && mesh.sha256.startsWith(managed[3]));
  });
  if (entries.length === 0) return { ...packed, status: managed ? "managed_missing" : "unlisted" };
  if (entries.length > 1) {
    const matches = entries.map(({record, image, mesh}) => ({
      id: record.id, title: record.spec.title, imageId: image.id,
      version: record.candidates.indexOf(image) + 1, name: mesh?.name ?? image.name, mesh: !!mesh,
    })).sort((a, b) => a.id.localeCompare(b.id) || a.version - b.version);
    return { ...packed, status: "ambiguous", matches };
  }
  const { record, image, mesh } = entries[0];
  const history = new Map(record.candidates.map(candidate => [candidate.id, candidate]));
  const lineage: SteamAssetVersion[] = [];
  const seen = new Set<string>();
  let complete = false;
  for (let item: AssetImage | undefined = image; item && !seen.has(item.id); item = history.get(item.retouch?.parentId ?? "")) {
    seen.add(item.id);
    lineage.unshift(versionOf(item));
    if (!item.retouch) { complete = true; break; }
  }
  const approval = record.status === "approved" && record.approval?.candidateId === image.id ? record.approval : undefined;
  const replacement = !approval && record.status === "approved" && record.candidates.find(candidate => candidate.id === record.approval?.candidateId);
  const replacementImage = replacement ? { id: replacement.id, version: record.candidates.indexOf(replacement) + 1,
    name: replacement.name, sha256: replacement.raster.sha256 } : null;
  const review = mesh && currentMeshReview(record, mesh);
  const meshApproved = review?.decision === "approved" && (!managed?.[4] || String(review.at) === managed[4]);
  let reviewIssue: string | undefined;
  if (mesh && !meshApproved) {
    if (review?.decision === "rejected") reviewIssue = "이 OBJ는 대장에서 반려됐습니다. 메시 검토에서 반려 사유를 확인하세요.";
    else if (review?.decision === "approved") reviewIssue = "빌드에 수록된 OBJ의 승인 시점이 대장의 최신 승인과 다릅니다. 최신 승인본으로 빌드를 다시 확인하세요.";
    else reviewIssue = "이 OBJ의 현재 승인 기록이 없습니다. 메시 검토에서 수록 파일을 확인하세요.";
  }
  const status = !complete ? "lineage_incomplete" : mesh && !meshApproved ? "mesh_review_pending" : !approval ? "superseded" : !record.spec.commercial || approval.licenseStatus !== "user_confirmed"
    || (mesh && (review?.meshProvenance?.license !== "user_confirmed" || !review.meshProvenance.notes?.trim()))
    || lineage.some(item => item.license !== "user_confirmed" || !item.licenseNotes?.trim()) ? "rights_pending" : "approved";
  return { ...packed, status, ledger: { id: record.id, title: record.spec.title, approvalAt: approval?.at, ...(approval && approval.licenseStatus !== "user_confirmed" && { approvalLicenseIssue: fileLicenseStatus(approval.licenseStatus) }), ...(!approval && { replacementImage }), ...(mesh ? { mesh: { name: mesh.name, reviewAt: review?.at, ...(reviewIssue && { reviewIssue }), origin: review?.meshProvenance?.origin ?? "unknown", license: fileLicenseStatus(review?.meshProvenance?.license), notes: review?.meshProvenance?.notes } } : {}), lineage } };
}

export function reconcileSteamAssets(inventory: BuildAssetInventory | undefined, loadLedger: () => AssetRecord[]): SteamAssets {
  if (!inventory) return MISSING_STEAM_ASSETS;
  const hashes = new Set(inventory.assets.map(asset => asset.sha256));
  const byHash = new Map<string, Entry[]>();
  try {
    for (const record of loadLedger()) {
      const images = new Map(record.candidates.map(image => [image.id, image]));
      const index = (hash: string, entry: Entry) => {
        if (!hashes.has(hash)) return;
        const entries = byHash.get(hash) ?? [];
        entries.push(entry);
        byHash.set(hash, entries);
      };
      for (const image of record.candidates) index(image.raster.sha256, { record, image });
      for (const mesh of record.editableSources ?? []) {
        const image = images.get(mesh.candidateId);
        if (image && /\.obj$/i.test(mesh.name)) index(mesh.sha256, { record, image, mesh });
      }
    }
  } catch {
    return { state: "unreadable", sourceSha256: inventory.sha256, rows: [] };
  }
  return { state: "available", sourceSha256: inventory.sha256, rows: inventory.assets.map(asset => assembleRow(asset, byHash)) };
}
