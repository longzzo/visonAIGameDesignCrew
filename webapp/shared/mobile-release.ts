export const MOBILE_STORES = { play: "Google Play · Android", ios: "App Store · iOS" } as const;
export type MobileStore = keyof typeof MOBILE_STORES;
export type MobileAccount = "unknown" | "organization" | "personal" | "new-personal" | "existing-personal";
export type MobileAnswer = "unknown" | "yes" | "no";
export type MobileScope = {
  appId: string; buildLabel: string; artifactSha256: string; regions: string; submissionDate: string; account: MobileAccount;
  androidApi: number; closedTesters: number; closedDays: number;
  xcode: number; iosSdk: number; iosDeployment: number;
  runtimeAi: MobileAnswer; aiPersonalData: MobileAnswer; externalBeta: MobileAnswer;
  billing: "unknown" | "none" | "store" | "regional";
};
export const EMPTY_MOBILE_SCOPE: MobileScope = {
  appId: "", buildLabel: "", artifactSha256: "", regions: "", submissionDate: "", account: "unknown",
  androidApi: 0, closedTesters: 0, closedDays: 0, xcode: 0, iosSdk: 0, iosDeployment: 0,
  runtimeAi: "unknown", aiPersonalData: "unknown", externalBeta: "unknown", billing: "unknown",
};
export type MobilePolicy = { id: string; edition: string; label: string; guidance: string; url?: string; checkedOn?: string; effective?: string };
export type MobileReview = { id: string; key: string; build?: Pick<MobileScope, "appId" | "buildLabel" | "artifactSha256">; result: "pass" | "hold"; reviewer: string; evidence: string; at: number };
export type MobileMilestone = {
  stage: "internal" | "submitted" | "returned" | "approved";
  reviewer: string; evidence: string; at: number; reviewKey: string; buildSha256: string;
  scope?: Pick<MobileScope, "appId" | "buildLabel" | "submissionDate" | "regions">;
};
export type MobileCandidate = {
  schema: 1; id: string; revision: number; store: MobileStore; mode: "team" | "test"; createdAt: number;
  scope: MobileScope; reviews: MobileReview[]; milestones: MobileMilestone[];
};
export type MobileCheck = MobilePolicy & { state: "pending" | "blocked" | "review" | "pass" | "na"; reason?: string; last?: MobileReview };
export type MobileCandidateView = MobileCandidate & { checks: MobileCheck[]; ready: boolean; currentStage?: MobileMilestone["stage"] };
export const MOBILE_STAGE_LABELS: Record<MobileMilestone["stage"], string> = {
  internal: "팀 검토 승인", submitted: "제출 확인", returned: "반려·수정 요청 확인", approved: "스토어 승인 확인",
};
