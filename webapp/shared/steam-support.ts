export const STEAM_ISSUE_CATEGORIES = {
  crash: "실행·충돌", progress: "저장·진행", gameplay: "전투·밸런스", art: "아트·음향", other: "기타",
} as const;

export type SteamSupportBuild = { candidateId: string; buildGuid: string; zipSha256: string };
export type SteamSupportCheck = {
  kind: "fix" | "rollback";
  outcome: "pass" | "fail";
  build: SteamSupportBuild;
  approvalRevision?: number;
  sessionId: string;
  sessionSha256: string;
  reviewer: string;
  observation: string;
  at: number;
};
export type SteamSupportIssue = {
  id: string;
  title: string;
  category: keyof typeof STEAM_ISSUE_CATEGORIES;
  owner: string;
  reproduction: string;
  reportedAt: number;
  incidentSessionId?: string;
  checks: SteamSupportCheck[];
};
export type SteamSupportLog = {
  schema: 1;
  appId: string;
  mode: "store" | "test";
  baseline: SteamSupportBuild;
  issues: SteamSupportIssue[];
};

export function steamIssueStatus(issue: SteamSupportIssue) {
  const last = issue.checks.at(-1);
  if (!last) return "재현·수정 확인 대기";
  if (last.kind === "rollback") return last.outcome === "pass" ? "원복 연습 확인" : "원복 재검증 필요";
  return last.outcome === "pass" ? "수정 검증 확인" : "수정 재검증 필요";
}
