import type { AssetRecord } from "./asset-store.mjs";
export interface ComfyCatalog { endpoint: string; models: string[]; samplers: string[]; schedulers: string[]; notice: string }
export interface ComfyPreview { previewHash: string; endpoint: string; positive: string; negative: string; width: number; height: number; notice: string; workflow: unknown }
export function checkComfy(port: number): Promise<ComfyCatalog>;
export function previewComfyGeneration(project: string, id: string, revision: number, input: unknown): ComfyPreview;
export function startComfyGeneration(project: string, id: string, revision: number, input: unknown): Promise<AssetRecord>;
export function collectComfyGeneration(project: string, id: string, revision: number): Promise<{ record: AssetRecord; pending: boolean; notice?: string }>;
export function abandonComfyGeneration(project: string, id: string, revision: number, input: unknown): AssetRecord;
