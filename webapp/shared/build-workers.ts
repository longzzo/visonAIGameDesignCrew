export type BuildTarget = { unity: string; sourceSha256: string };
export type BuildOutcome = "succeeded" | "failed" | "canceled";
export type BuildResult = {
  outcome: BuildOutcome;
  exitCode: number | null;
  reason: "completed" | "source-changed" | "snapshot-failed" | "editor-failed" | "invalid-artifact" | "transfer-failed" | "canceled" | "lease-lost" | "interrupted";
  buildGuid?: string;
  artifactSha256?: string;
  playerDataSha256?: string;
};
export type BuildWorkerView = { id: string; name: string; enabled: boolean; online: boolean; target?: BuildTarget };
export type BuildBundle = { bytes: number; sha256: string; fileCount: number };
export type PackedAsset = { path: string; guid: string; sha256: string };
export type BuildAssetInventory = { sha256: string; assets: PackedAsset[] };
export type WindowsBuildReceipt = {
  jobId: string;
  buildGuid: string;
  sourceSha256: string;
  playerDataSha256: string;
  bundle: BuildBundle;
  inventory?: BuildAssetInventory;
  createdAt: number;
};
export type BuildJobStatus = "queued" | "leased" | "running" | "uncertain" | "canceling" | BuildOutcome;
export type BuildJobView = {
  id: string;
  workerId: string;
  target: BuildTarget;
  status: BuildJobStatus;
  createdAt: number;
  history: { at: number; event: "queued" | "claimed" | "started" | "packageReceived" | "cancelRequested" | "succeeded" | "failed" | "canceled" }[];
  result?: BuildResult;
  bundle?: BuildBundle;
};
