import type {AssetRecord} from "./asset-store.mjs";
export interface AssetSummary {
  id:string;project:string;revision:number;title:string;status:AssetRecord["status"];updatedAt:number;candidates:number;
  generation:null|{id:string;status:NonNullable<AssetRecord["generation"]>["status"]};
  images?: Array<{ id: string; name: string; version: number; artist?: string; reviewers?: string[];
    license?: "restricted" | "unknown" | "user_confirmed"; licenseBasisId?: string | null }>;
  aiLineageCount?:number;
  lineageCounts?: Record<"ai" | "human" | "unknown", number>;
  licenseCounts?:Record<"restricted"|"unknown"|"user_confirmed",number>;
  approvedImage?: { id: string; version: number; name: string; license: "restricted" | "unknown" | "user_confirmed";
    licenseBasis?: { id: string; version: number; name: string } | null;
    lineage?: "ai" | "human" | "unknown"; aiSourceVersion?: number } | null;
  transferredImage?: { id: string; version: number; name: string } | null;
  rejectedMeshes?: { id: string; version: number; name: string; reviewer?: string; reason?: string;
    followUps?: { id: string; version: number; name: string; status: "pending" | "approved" | "rejected" }[] }[];
  pendingMeshes?: { id: string; version: number; name: string }[];
  meshRights?: { id: string; version: number; name: string; license: "restricted" | "unknown" | "user_confirmed" }[];
  failedInspections?: { id:string; version:number; name:string; errors:string[];
    revisions?: { id:string; version:number; name:string; passed:boolean | null }[] }[];
  commentedVersions?: { id:string; version:number; count:number }[];
  needsRestoreReview?:boolean;
  restoreCandidateId?: string;
  buildEvidenceCount?:number;
  transferAt:number|null;settingsId:string|null;settingsAt:number|null;
}
export function summarizeAsset(record:AssetRecord):AssetSummary;
