import crypto from "node:crypto";
import type { SteamPublication } from "../shared/steam-operations.ts";
import type { SteamCandidateView } from "../shared/steam-release.ts";
import { STEAM_ISSUE_CATEGORIES, steamIssueStatus, type SteamSupportCheck, type SteamSupportLog } from "../shared/steam-support.ts";
import type { playtestEvidence } from "./playtest-api.ts";
import { SteamOperationsError } from "./steam-operations.ts";

const bad = (message: string): never => { throw new SteamOperationsError(400, message); };
const conflict = (message: string): never => { throw new SteamOperationsError(409, message); };

function label(value: unknown, name: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\0\uFFFD]/.test(value)
    || /(?:https?:\/\/\S*[?&](?:key|token|auth|code)=)|\b(?:sk-(?:proj-)?|ghp_|github_pat_|nvapi-|xox[baprs]-)[A-Za-z0-9_-]{12,}\b|authorization\s*[:=]\s*bearer/i.test(value)) {
    return bad(name + "을 확인하세요. 재현용 정보와 내부 참조만 입력하세요.");
  }
  return value.trim();
}

function snapshot(candidate: SteamCandidateView) {
  return { candidateId: candidate.id, buildGuid: candidate.build.buildGuid, zipSha256: candidate.build.bundle.sha256 };
}

export function initialSteamSupport(pub: SteamPublication, candidateId: string): SteamSupportLog {
  return { schema: 1, appId: pub.appId, mode: pub.mode, issues: [],
    baseline: { candidateId, buildGuid: pub.buildGuid, zipSha256: pub.zipSha256 } };
}

export async function updateSteamSupport(log: SteamSupportLog, input: Record<string, unknown>, find: {
  build: (id: unknown) => Promise<SteamCandidateView | null>;
  session: (id: unknown) => ReturnType<typeof playtestEvidence>;
}, now: number): Promise<SteamSupportLog> {
  if (input.action === "issue-add") {
    if (log.issues.length >= 100) return conflict("이 출시 빌드의 이슈 기록 한도에 도달했습니다.");
    const category = input.category;
    if (typeof category !== "string" || !Object.prototype.hasOwnProperty.call(STEAM_ISSUE_CATEGORIES, category)) return bad("이슈 분류를 선택하세요.");
    const incident = input.sessionId ? find.session(input.sessionId) : null;
    if (input.sessionId && (incident?.buildGuid !== log.baseline.buildGuid || log.mode === "store" && incident?.cohortTest)) {
      return conflict("문제가 발생한 빌드의 플레이 기록을 선택하세요.");
    }
    return { ...log, issues: [...log.issues, {
      id: crypto.randomUUID(), title: label(input.title, "제목", 120), category: category as keyof typeof STEAM_ISSUE_CATEGORIES,
      owner: label(input.owner, "담당자", 64), reproduction: label(input.reproduction, "관찰 또는 재현 절차", 1500),
      reportedAt: now, incidentSessionId: incident?.sessionId, checks: [],
    }] };
  }
  const issue = log.issues.find(item => item.id === input.issueId);
  if (!issue) return bad("확인할 이슈를 선택하세요.");
  if (issue.checks.length >= 20) return conflict("이 이슈의 검증 기록 한도에 도달했습니다.");
  if ((input.action !== "fix-test" && input.action !== "rollback-test") || (input.outcome !== "pass" && input.outcome !== "fail")) {
    return bad("검증 종류와 통과·실패를 선택하세요.");
  }
  const rollback = input.action === "rollback-test";
  const lastFix = issue.checks.filter(check => check.kind === "fix").at(-1);
  if (rollback && lastFix?.outcome !== "pass") return conflict("이 이슈에서 수정 빌드의 통과를 먼저 확인하세요.");
  const build = await find.build(rollback ? log.baseline.candidateId : input.candidateId);
  if (!build?.buildLinked || build.scope.appId !== log.appId) return conflict("같은 AppID의 검증 가능한 Windows ZIP을 선택하세요.");
  if (!rollback && (build.build.buildGuid === log.baseline.buildGuid || build.build.bundle.sha256 === log.baseline.zipSha256)) {
    return conflict("이슈가 발생한 빌드와 다른 수정 빌드를 선택하세요.");
  }
  if (rollback) {
    const currentFix = await find.build(lastFix?.build.candidateId);
    if (!currentFix?.buildLinked || currentFix.scope.appId !== log.appId || currentFix.build.bundle.sha256 !== lastFix?.build.zipSha256) {
      return conflict("직전 수정 빌드와 같은 ZIP을 확인한 뒤 원복을 연습하세요.");
    }
  } else if (input.outcome === "pass" && !build.localApprovalCurrent) {
    return conflict("수정 빌드의 팀 검토와 내부 승인을 먼저 기록하세요.");
  }
  const proof = find.session(input.sessionId);
  if (!proof || proof.buildGuid !== build.build.buildGuid || proof.truncated || log.mode === "store" && proof.cohortTest
    || (input.outcome === "pass" && proof.capture !== "player")) {
    return conflict("이 빌드의 온전한 검증 세션을 선택하세요. 통과는 직접 플레이 기록이 필요합니다.");
  }
  if (proof.sessionId === issue.incidentSessionId || issue.checks.some(check => check.sessionId === proof.sessionId)) {
    return conflict("이 이슈에 이미 쓴 세션입니다. 별도 검증 기록을 가져오세요.");
  }
  const check: SteamSupportCheck = {
    kind: rollback ? "rollback" : "fix", outcome: input.outcome, build: snapshot(build),
    approvalRevision: !rollback && input.outcome === "pass" ? build.revision : undefined,
    sessionId: proof.sessionId, sessionSha256: proof.sha256, reviewer: label(input.reviewer, "검토자", 64),
    observation: label(input.observation, "검증 관찰", 1500), at: now,
  };
  const next = { ...issue, checks: [...issue.checks, check] };
  return { ...log, issues: log.issues.map(item => item.id === issue.id ? next : item) };
}

export function steamSupportMarkdown(log: SteamSupportLog) {
  const safe = (value: string) => value.replace(/[<>&\[\]`*_\\]/g, "\\$&").replace(/[\r\n]+/g, " ");
  const lines = ["# Steam 지원과 패치 검토", "", log.mode === "test" ? "**시험 기록**" : "**담당자 검토 기록**", "",
    `- AppID ${log.appId} · 기준 Windows 빌드 ${log.baseline.buildGuid}`, `- 기준 ZIP SHA-256 ${log.baseline.zipSha256}`];
  for (const issue of log.issues) {
    lines.push("", `## ${safe(issue.title)}`, "", `- 이슈 ${issue.id} · ${STEAM_ISSUE_CATEGORIES[issue.category]} · ${safe(issue.owner)} · ${steamIssueStatus(issue)}`,
      `- 접수 ${new Date(issue.reportedAt).toISOString()} · 관찰 또는 재현 ${safe(issue.reproduction)}`);
    if (issue.incidentSessionId) lines.push(`- 문제 발생 세션 ${issue.incidentSessionId}`);
    for (const check of issue.checks) {
      lines.push(`- ${check.kind === "rollback" ? "원복 연습" : "수정 검증"} · ${check.outcome === "pass" ? "통과" : "실패"} · ${new Date(check.at).toISOString()} · ${safe(check.reviewer)}`,
        `  - 빌드 ${check.build.buildGuid} · ZIP SHA-256 ${check.build.zipSha256}${check.approvalRevision !== undefined ? ` · 승인 개정 ${check.approvalRevision}` : ""}`,
        `  - 플레이 기록 ${check.sessionId} · SHA-256 ${check.sessionSha256}`, `  - 관찰 ${safe(check.observation)}`);
    }
  }
  return lines.join("\n") + "\n";
}
