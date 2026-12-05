import type { AssetRecord } from "./asset-store.mjs";
export interface AssetTransferPreview { materialLibraries?: string[]; revision: number; coplayDeclaration: "declared" | "unlisted" | "unknown"; workdir: string; unityVersion: string; destination: string; imagePath: string; files: { name: string; sha256: string; bytes: number }[]; existing: boolean; licenseStatus: string; previewHash: string }
export function previewAssetTransfer(project: string, id: string, revision: number, workdir: string, includeMesh?: boolean): AssetTransferPreview;
export function transferAssetToUnity(project: string, id: string, revision: number, input: unknown): { record: AssetRecord; transfer: unknown; reused: boolean };
