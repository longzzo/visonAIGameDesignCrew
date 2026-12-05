import type { AssetRecord } from "../server/asset-store.mjs";

export function pendingRestoreEvent(record: Pick<AssetRecord, "status" | "history"> | null) {
  if (record?.status !== "review") return null;
  const history = record.history ?? [];
  let latestRestore = null;
  for (let index = history.length - 1; index >= 0; index--) {
    const event = history[index];
    if (event.action === "approved") break;
    if (event.action === "restored_requires_review") {
      latestRestore ??= event;
      if (event.candidateId) return event;
    }
  }
  return latestRestore;
}
