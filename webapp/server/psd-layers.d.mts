import type {AssetRecord,AssetEditableSource} from "./asset-store.mjs";
export function withSourceMetadata(record: AssetRecord): AssetRecord;
export function inspectPsdLayers(data: Uint8Array): NonNullable<AssetEditableSource["psd"]>;
