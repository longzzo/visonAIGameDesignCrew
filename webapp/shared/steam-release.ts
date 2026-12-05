import type { PackedAsset, WindowsBuildReceipt } from "./build-workers.ts";
import type { SteamDesignReview, SteamDesignView } from "./steam-design.ts";

export const STEAM_RULE_IDS = [
  "account", "coming-soon", "store-review", "build-review", "rights", "content-survey", "live-ai", "germany-rating", "qa", "publishing",
] as const;
export type SteamRuleId = typeof STEAM_RULE_IDS[number];
export type SteamRule = {
  id: SteamRuleId;
  version: string;
  label: string;
  owner: string;
  guidance: string;
  source?: { url: string; label: string; checkedOn: string; effectiveOn?: string };
};
export type SteamScope = {
  appId: string;
  regions: string;
  account: "unknown" | "initial" | "other";
  feePaidAt: string;
  comingSoonAt: string;
  plannedAt: string;
  preGenerated: "unknown" | "yes" | "no";
  liveGenerated: "unknown" | "yes" | "no";
};
export const steamScopeFieldsByRule: Record<SteamRuleId, (keyof SteamScope)[]> = {
  account: ["appId", "account", "feePaidAt", "plannedAt"],
  "coming-soon": ["appId", "comingSoonAt", "plannedAt"],
  "store-review": ["appId", "regions"],
  "build-review": ["appId"],
  rights: ["regions", "preGenerated", "liveGenerated"],
  "content-survey": ["appId", "regions", "preGenerated", "liveGenerated"],
  "live-ai": ["appId", "liveGenerated"],
  "germany-rating": ["appId", "regions", "plannedAt"],
  qa: [],
  publishing: ["appId", "regions", "plannedAt"],
};

export const INITIAL_STEAM_SCOPE: SteamScope = {
  appId: "", regions: "", account: "unknown", feePaidAt: "", comingSoonAt: "", plannedAt: "",
  preGenerated: "unknown", liveGenerated: "unknown",
};
export type SteamDecision = {
  rule: SteamRuleId; scopeKey: string; verdict: "pass" | "hold"; reviewer: string;
  reference: string; playtestId?: string; at: number;
};
export type SteamApproval = { reviewer: string; note: string; at: number; revision: number; checklistKey: string };
export type SteamCandidate = {
  schema: 1; id: string; revision: number; createdAt: number; verifiedAt: number; build: WindowsBuildReceipt; scope: SteamScope;
  decisions: SteamDecision[]; approvals: SteamApproval[]; designReviews?: SteamDesignReview[];
};
export type SteamPlaytest = { sessionId: string; capture: "player" | "automated"; durationMs: number; truncated: boolean };
export type SteamAssetVersion = {
  name: string; sha256: string; origin: "unknown" | "ai_generated" | "human_made" | "mixed";
  artist?: string; license: "unknown" | "user_confirmed" | "restricted"; licenseNotes: string;
};
export type SteamAssetRow = PackedAsset & {
  matches?: { id: string; title: string; imageId: string; version: number; name: string; mesh: boolean }[];
  status: "approved" | "superseded" | "rights_pending" | "mesh_review_pending" | "unlisted" | "ambiguous" | "managed_missing" | "lineage_incomplete";
  ledger?: { id: string; title: string; approvalAt?: number; approvalLicenseIssue?: SteamAssetVersion["license"]; replacementImage?: { id: string; version: number; name: string; sha256: string } | null; mesh?: { name: string; reviewAt?: number; reviewIssue?: string; origin: SteamAssetVersion["origin"]; license: SteamAssetVersion["license"]; notes?: string }; lineage: SteamAssetVersion[] };
};
export type SteamAssets = {
  state: "available" | "missing" | "unreadable"; sourceSha256?: string; rows: SteamAssetRow[];
};
export const STEAM_INVENTORY_SCOPE = "Unity 빌드 보고서가 패킹된 에셋의 원본으로 기록한 Assets/ 경로를 표시합니다. 컴파일된 C# 소스 전체, 별도 번들, 외부 콘텐츠는 추가 검토가 필요합니다.";
export const STEAM_ASSET_STATES: Record<SteamAssetRow["status"], string> = {
  approved: "현재 승인본", superseded: "현재 승인본과 다름", rights_pending: "상업 사용권 확인 필요",
  lineage_incomplete: "원본 시안 연결 확인 필요",
  mesh_review_pending: "수록 OBJ의 승인 재확인 필요", unlisted: "대장 미연결", ambiguous: "여러 대장 행과 일치", managed_missing: "관리 에셋 기록 불일치",
};
export const duplicateAssetHelp = "파일 내용이 같은 기록입니다. 후보를 열어도 대장에 연결되거나 승인되지 않습니다. 실제 사용한 시안을 확인하고 해당 대장에서 Unity로 내보낸 관리 경로를 유지해 다시 빌드하세요.";
export function buildAssetOrigin(row: SteamAssetRow) {
  const mesh = row.ledger?.mesh;
  const versions = mesh ? [mesh] : row.ledger?.lineage ?? [];
  return {
    aiRecorded: versions.some(version => version.origin === "ai_generated" || version.origin === "mixed"),
    needsSource: row.status === "lineage_incomplete" || versions.length === 0 || versions.some(version => version.origin === "unknown"),
  };
}

function matchingLicenseSources(row: SteamAssetRow, matches: (license: SteamAssetVersion["license"], notes?: string) => boolean): string[] {
  const ledger = row.ledger;
  if (!ledger) return [];
  const sources = ledger.lineage.flatMap((version, index) => {
    if (!matches(version.license, version.licenseNotes)) return [];
    const role = index === 0 && row.status !== "lineage_incomplete" ? "원본" : "리터치";
    return [role + " · " + version.name];
  });
  if (ledger.mesh && matches(ledger.mesh.license, ledger.mesh.notes)) sources.push("OBJ · " + ledger.mesh.name);
  return sources;
}

export function restrictedAssetSources(row: SteamAssetRow) {
  const sources = matchingLicenseSources(row, license => license === "restricted");
  if (row.ledger?.approvalLicenseIssue === "restricted") sources.push("승인 당시 사용권");
  return sources;
}

export function unconfirmedLicenseSources(row: SteamAssetRow) {
  const sources = matchingLicenseSources(row, license => license === "unknown");
  if (row.ledger?.approvalLicenseIssue === "unknown") sources.push("승인 당시 사용권");
  return sources;
}

export function missingLicenseNotes(row: SteamAssetRow) {
  return matchingLicenseSources(row, (_, notes) => !notes?.trim());
}

export function preGeneratedEvidenceNote(answer: SteamScope["preGenerated"], assets: SteamAssets) {
  if (answer !== "no" || assets.state !== "available") return "";
  const aiFiles = assets.rows.filter(row => buildAssetOrigin(row).aiRecorded);
  if (!aiFiles.length) return "";
  return `사전 생성 AI가 ‘미사용’으로 선택되어 있고, 수록 파일 ${aiFiles.length}개의 제작 이력에 AI 사용 기록이 있습니다. 수록 경로와 대장 원본을 대조해 답변 근거를 확인하세요.`;
}

export function buildOriginSummary(rows: SteamAssetRow[]) {
  let aiRecorded = 0, needsSource = 0;
  for (const row of rows) {
    const evidence = buildAssetOrigin(row);
    if (evidence.aiRecorded) aiRecorded++;
    if (evidence.needsSource) needsSource++;
  }
  return `수록 파일 기준 · AI 사용 기록 ${aiRecorded}개 · 제작 경위 확인 필요 ${needsSource}개`;
}

export const STEAM_ASSET_ORIGINS: Record<SteamAssetVersion["origin"], string> = {
  unknown: "확인 전", ai_generated: "AI 생성", human_made: "사람 제작", mixed: "AI와 사람 공동 작업",
};
export const STEAM_ASSET_LICENSES: Record<SteamAssetVersion["license"], string> = {
  unknown: "확인 전", user_confirmed: "사용자 확인", restricted: "사용 제한",
};
export type SteamCheck = SteamRule & {
  assetReviewKey?: string;
  state: "pending" | "blocked" | "review" | "pass" | "na";
  hint?: string;
  decision?: SteamDecision;
};
export type SteamCandidateView = SteamCandidate & {
  checks: SteamCheck[];
  playtests: SteamPlaytest[];
  outsidePlaytestStatus?: string;
  assets: SteamAssets;
  design: SteamDesignView;
  buildLinked: boolean;
  minimumReleaseAt: number | null;
  readyForApproval: boolean;
  localApprovalCurrent: boolean;
};
