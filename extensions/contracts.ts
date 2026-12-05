/** P4 설계 계약 v1. 실행기·플러그인 로더가 아니며 어떤 외부 프로그램도 실행하지 않는다. */
export type ExtensionId = "blender-export" | "aseprite-export" | "local-image-to-3d" | "unity-cli";
export type Capability = "mesh-export" | "sprite-sheet-export" | "image-to-mesh" | "unity-tests" | "unity-game-view";
export type Hash = string; // 호스트는 SHA-256 64자리 형식을 실제로 검증해야 한다.
export interface FileRef {
  artifactId: string;
  relativePath: string; // 승인된 staging 루트 내부, 링크/ADS/절대 경로/.. 금지
  sha256: Hash;
  bytes: number;
  mediaType: string;
}
export interface Provenance {
  sourceIds: string[];
  tool: { id: ExtensionId; version: string; executableSha256: Hash };
  model: null | { repository: string; revision: string; weightsSha256: Hash };
  recipe: { id: string; version: string; sha256: Hash };
  licenses: { subject: "tool" | "script" | "model" | "input"; url: string; revision: string;
    status: "unreviewed" | "user_confirmed" | "restricted"; note: string }[];
}
export interface ExtensionRequest {
  schemaVersion: 1;
  requestId: string;
  project: string;
  assetId: string | null;
  goal: null | { goalId: string; taskId: string; attemptId: string; workspaceRevision: Hash };
  capability: Capability;
  inputs: FileRef[];
  recipeId: string; // 등록된 고정 작업만 허용한다. 사용자 코드·셸 명령은 받지 않는다.
  parameters: Readonly<Record<string, string | number | boolean>>; // 작업별 엄격한 스키마로 검증한다.
}
export interface Binding {
  extensionId: ExtensionId;
  version: string;
  executableSha256: Hash;
  instanceId: string | null;
  projectRootHash: Hash | null; // 정규화한 실제 경로와의 대조는 호스트가 수행한다.
  protocolVersion: string;
}
export interface ProbeResult {
  binding: Binding | null;
  compatibility: "not_installed" | "unverified" | "incompatible" | "verified";
  capabilities: Capability[];
  evidenceIds: string[];
  blockers: string[];
}
export interface ExtensionPreview {
  schemaVersion: 1;
  request: ExtensionRequest;
  binding: Binding;
  provenance: Provenance;
  stagingId: string;
  expectedOutputs: { relativePath: string; mediaType: string; maxBytes: number }[];
  permissions: {
    readArtifacts: string[];
    writeStagingOnly: true;
    modifiesUnityProject: boolean;
    usesGpu: boolean;
    network: "none" | "loopback" | "approved-hosts";
    hosts: string[];
    sends: { artifactId: string; sha256: Hash; purpose: string }[];
    paid: boolean;
    credentialRef: string | null; // 키의 값이나 로그인 캐시를 넣지 않는다.
  };
  limits: { maxMinutes: number; maxCalls: number; maxOutputBytes: number; maxCost: number | null; currency: string | null };
  previewHash: Hash; // 입력·설정·도구·권한·비용·출력 계획 전체를 호스트가 해시한다.
}
export interface UserGrant {
  source: "user";
  previewHash: Hash;
  approvedAt: number;
  expiresAt: number;
}
export interface JobHandle {
  requestId: string;
  previewHash: Hash;
  binding: Binding;
  externalJobId: string | null;
  owner: { pid: number; processStartedAt: number; childPids: number[] } | null;
}
export type JobObservation = {
  state: "running" | "outcome_unknown" | "canceled" | "failed" | "outputs_ready";
  observedAt: number;
  binding: Binding;
  evidenceIds: string[];
  summary: string;
};
export interface CollectedOutputs {
  status: "needs_review"; // 완료·사용자 승인·Unity 적용을 자동 선언하지 않는다.
  requestId: string;
  previewHash: Hash;
  files: FileRef[];
  provenance: Provenance;
  checks: { name: string; status: "passed" | "failed" | "unknown"; evidenceId: string }[];
}
export interface HostContext {
  signal: AbortSignal;
  stagingRoot: string;
  workdir: string | null;
  leaseId: string; // 기존 workspace-lease의 살아 있는 소유자와 연결한다.
}
export interface PlannedExtensionAdapter {
  readonly id: ExtensionId;
  readonly contractVersion: 1;
  probe(context: HostContext): Promise<ProbeResult>;
  preview(request: ExtensionRequest, context: HostContext): Promise<ExtensionPreview>;
  submit(preview: ExtensionPreview, grant: UserGrant, context: HostContext): Promise<JobHandle>;
  observe(job: JobHandle, context: HostContext): Promise<JobObservation>;
  collect(job: JobHandle, context: HostContext): Promise<CollectedOutputs>;
  cancelOwnedJob(job: JobHandle, context: HostContext): Promise<{ confirmedStopped: boolean; evidenceIds: string[] }>;
}
