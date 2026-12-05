export interface AssetSpec { title: string; kind: "icon" | "background" | "texture" | "ui"; purpose: string; brief: string; width: number; height: number; format: "png" | "jpeg"; alpha: "transparent" | "clear_pixels" | "opaque" | "any"; palette: string[]; commercial: boolean }
export interface AssetProvenance { tool: string; model: string; settings: string; source: string; licenseStatus: "unknown" | "user_confirmed" | "restricted"; licenseNotes: string; verification: string }
export interface AssetEditableSource { psd?: {state:"unknown"} | {state:"parsed";width:number;height:number;count:number;groups:number;layers:{name:string;hidden:boolean;section:number;width:number;height:number;id?:number;hash:string}[]}; candidateId: string; name: string; bytes: number; sha256: string; addedAt: number }
export interface AssetHistoryEntry {
  prefabPath?: string; guid?: string; meshPath?: string; prefabHash?: string; appliedHash?: string;
  original?: string; next?: string; verification?: { source: string; observed: string; diskHash: string };
}
export interface AssetHistoryEntry { meshProvenance?: { origin: "unknown" | "ai_generated" | "human_made" | "mixed"; license: AssetProvenance["licenseStatus"]; notes: string }; meshHash?: string; decision?: "approved" | "rejected" }
export function reviewAssetMesh(project: string, id: string, revision: number, input: unknown): AssetRecord;
export interface AssetRetouch { parentId: string; artist: string; notes: string }
export interface AssetHistoryEntry { requestReview?: {sha:string; count:number}; at: number; action: string; imageId?: string; candidateId?: string; notes?: string; author?: string; source?: "team" | "ai" | "local_ai"; restored?: boolean; comparisonBaselineId?: string; approval?: NonNullable<AssetRecord['approval']> }
export interface AssetImage { artRequest?: {sha: string; brief: string}; retouch?: AssetRetouch; origin?: "unknown" | "ai_generated" | "human_made" | "mixed"; id: string; name: string; base64: string; raster: { mime: string; width: number; height: number; bytes: number; sha256: string; transparentPixels: number; visiblePixels: number; sampledColors: string[] }; provenance: AssetProvenance; inspection: null | { passed: boolean; errors: string[]; notice: string }; addedAt: number }
export interface AssetUnitySettingsEvidence { id: string; at: number; workdir: string; imagePath: string; sha256: string; metaHash: string; profile: { name: string }; sourceSize?: { width: number; height: number }; beforeSize?: { width: number; height: number }; beforePixelsPerUnit?: number; observed: { spritePixelsPerUnit?: number; width?: number; height?: number; guid: string; textureLoaded: boolean; spriteLoaded: boolean }; source: string; status: string; sceneApplied: false }
export interface AssetBuildEvidence {
  sceneLabel?: string;
  id: string;
  at: number;
  candidateIds: { A: string; B: string };
  report: { assetId: string; sourceRevision: number; builds: Record<"A" | "B", { BuildGUID: string; Unity: string; PlayerDataSHA256: string }>;
    runs: Record<"Run-A" | "Run-B" | "Run-Restore-A", { screenshotSha256: string; observedParticles?: number; meshVertices?: number; spriteWidth?: number; spriteHeight?: number; warningTick?: number; burstTick?: number }> };
}
export interface AssetFrameReview {
  id: string;
  evidenceId: string;
  variant: "A" | "B";
  frameHash: string;
  buildGuid: string;
  x: number;
  y: number;
  author: string;
  notes: string;
  at: number;
  replySource?: { invite?: {id:string;label:string}; packetKey: string; acceptedBy: string };
  resolution?: { author: string; notes: string; followUpEvidenceId: string | null; at: number };
}
export interface AssetRecord { frameReviews?: AssetFrameReview[]; buildEvidence?: AssetBuildEvidence[]; editableSources?: AssetEditableSource[]; unitySettings?: AssetUnitySettingsEvidence[] }
export interface AssetRecord { schemaVersion: 1; id: string; project: string; revision: number; status: "draft" | "review" | "approved"; spec: AssetSpec; specHash: string; candidates: AssetImage[]; references: AssetImage[]; approval: null | { candidateId: string; notes: string; licenseStatus: string; at: number }; createdAt: number; updatedAt: number; history: AssetHistoryEntry[]; generation?: { jobId: string; promptId: string | null; status: "submitting" | "queued" | "unknown" | "collected" | "failed" | "abandoned"; error?: string }; transfers?: { at: number; candidateId?: string; workdir: string; imagePath: string; meshPath?: string; meshSha256?: string; sha256: string; status: string; unityVerified: false }[] }
export function normalizeAssetSpec(input: unknown): AssetSpec;
export function readAsset(project: string, id: string): AssetRecord;
export function listAssets(project: string): AssetRecord[];
export function listAssetSummaries(project: string, selectedId?: string | null): import("./asset-summary.mjs").AssetSummary[];
export function createAsset(project: string, input: unknown): AssetRecord;
export function addAssetImage(project: string, id: string, revision: number, input: unknown): Promise<{ record: AssetRecord; duplicate: boolean }>;
export function copyGalleryAsset(project: string, id: string, revision: number, input: unknown): Promise<{ record: AssetRecord; duplicate: boolean }>;
export function addRetouchComment(project: string, id: string, revision: number, input: unknown): AssetRecord;
export function approveAsset(project: string, id: string, revision: number, input: unknown): Promise<AssetRecord>;
export function rebindRestoredAsset(input: unknown, sourceProject: string, targetProject: string): AssetRecord;
export function rejectAssetRetouch(project: string, id: string, revision: number, input: unknown): AssetRecord;
export interface AssetRecord { prefabTarget?: { exactRestore?: boolean; stage?: "prepared" | "applied" | "restored"; prefabPath: string; workdir: string; candidateId: string; at: number; meshHash: string; guid: string; prefabHash: string; meshPath: string } }
