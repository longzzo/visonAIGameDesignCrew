import type { AssetImage, AssetRecord } from "../server/asset-store.mjs";

export const licenseLabels = { restricted: "사용 제한", unknown: "확인 필요", user_confirmed: "사용자 확인" };

export function fileLicenseStatus(value: unknown): keyof typeof licenseLabels {
  return value === "restricted" || value === "user_confirmed" ? value : "unknown";
}

export function licenseLabel(value: unknown): string {
  return licenseLabels[fileLicenseStatus(value)];
}

export function assetLicense(record: Pick<AssetRecord, "candidates">, selected: AssetImage) {
  const visited = new Set<string>();
  let current: AssetImage | undefined = selected;
  let unresolved: AssetImage | undefined;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    const status = fileLicenseStatus(current.provenance.licenseStatus);
    if (status === "restricted") return { status, source: current };
    if (status !== "user_confirmed") unresolved = current;
    if (!current.retouch) {
      return unresolved ? { status: "unknown" as const, source: unresolved } : { status: "user_confirmed" as const, source: selected };
    }
    const parentId: string = current.retouch.parentId;
    current = record.candidates.find(image => image.id === parentId);
  }
  return { status: "unknown" as const, source: undefined };
}
