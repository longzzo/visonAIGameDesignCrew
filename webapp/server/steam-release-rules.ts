import { steamScopeFieldsByRule } from "../shared/steam-release.ts";
import crypto from "node:crypto";
import type { SteamAssets, SteamCandidate, SteamCandidateView, SteamCheck, SteamPlaytest, SteamRule, SteamRuleId, SteamScope } from "../shared/steam-release.ts";
import { MISSING_STEAM_ASSETS } from "./steam-release-assets.ts";
import { designRequired } from "./steam-design.ts";

const official = (label: string, page: string, effectiveOn?: string) => ({
  label, url: "https://partner.steamgames.com/doc/" + page, checkedOn: "2026-12-03", effectiveOn,
});
export const STEAM_RULES: SteamRule[] = [
  { id: "account", version: "1", label: "온보딩·앱 수수료", owner: "출시 담당",
    guidance: "Steamworks 온보딩과 수수료 결제를 확인합니다. 첫 몇 타이틀에 해당하면 결제 후 21일을 계획에 반영합니다.",
    source: official("Steamworks 온보딩", "gettingstarted/onboarding") },
  { id: "coming-soon", version: "1", label: "공개 출시 예정 페이지", owner: "출시 담당",
    guidance: "공개 Coming Soon 페이지의 게시 시점과 공개 예정 시점 사이에 최소 14일이 있는지 확인합니다.",
    source: official("Coming Soon", "store/coming_soon") },
  { id: "store-review", version: "1", label: "상점 페이지·가격 심사", owner: "출시 담당",
    guidance: "상점 설명과 가격 심사를 확인하고, 게임 빌드 심사보다 상점 페이지를 먼저 접수한 근거를 남깁니다.",
    source: official("Steam 출시 절차", "store/releasing") },
  { id: "build-review", version: "1", label: "기본 브랜치·빌드 심사", owner: "빌드 담당",
    guidance: "Steamworks 기본 브랜치의 빌드와 이 후보의 GUID를 연결합니다. 디포, 실행 옵션과 빌드 심사 결과를 확인합니다.",
    source: official("Steam 심사 절차", "store/review_process") },
  { id: "rights", version: "2", label: "수록 에셋·권리 확인", owner: "아트 책임자",
    guidance: "빌드의 승인본과 원본·리터치 사용권을 대조합니다. 대장 밖의 파일과 별도 번들·외부 콘텐츠는 포함 여부와 권리 근거를 직접 남깁니다." },
  { id: "content-survey", version: "2", label: "Steam 콘텐츠 설문", owner: "아트·출시 담당",
    guidance: "수록 목록의 제작 방식에 더해 실제 플레이어가 접하는 사전 생성 AI 콘텐츠와 실행 중 생성 콘텐츠를 확인합니다.",
    source: official("Steam 콘텐츠 설문", "gettingstarted/contentsurvey") },
  { id: "live-ai", version: "1", label: "실시간 생성 AI 보호장치", owner: "QA·출시 담당",
    guidance: "인게임 생성 기능의 금지 콘텐츠 방지책과 실제 검증 근거를 설문 답변에 연결합니다.",
    source: official("Steam 콘텐츠 설문", "gettingstarted/contentsurvey") },
  { id: "germany-rating", version: "1", label: "독일 등급 확인", owner: "출시 담당",
    guidance: "독일 배포에 유효한 등급이 표시되는지 Steamworks에서 확인합니다.",
    source: official("Steam 독일 등급 안내", "gettingstarted/contentsurvey/germany", "2024-11-15") },
  { id: "qa", version: "1", label: "팀 플레이 인수", owner: "QA",
    guidance: "이 빌드의 직접 플레이 기록을 선택하고 저장·재시작, 접근성, 상점이 약속한 기능을 확인한 근거를 적습니다." },
  { id: "publishing", version: "1", label: "공개 권한·배포 범위", owner: "출시 책임자",
    guidance: "담당자가 해당 AppID에서 앱 변경 게시 및 가격·할인 관리 권한과 배포 지역을 확인합니다.",
    source: official("Steam 출시 절차", "store/releasing") },
];

const day = 86_400_000;
const digest = (value: unknown) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function kstInstant(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const instant = Date.parse(value + "+09:00");
  return Number.isFinite(instant) && new Date(instant + 9 * 3_600_000).toISOString().slice(0, 16) === value ? instant : null;
}

export function reviewKey(rule: SteamRule, candidate: SteamCandidate, assets = MISSING_STEAM_ASSETS) {
  return digest([rule.id, rule.version, rule.guidance, rule.source?.url, rule.source?.effectiveOn,
    candidate.build.bundle.sha256, ...steamScopeFieldsByRule[rule.id].map(field => candidate.scope[field]),
    ...(rule.id === "rights" || rule.id === "content-survey" ? [assets] : [])]);
}

function reason(rule: SteamRuleId, scope: SteamScope) {
  const planned = kstInstant(scope.plannedAt);
  const fee = kstInstant(scope.feePaidAt);
  const coming = kstInstant(scope.comingSoonAt);
  if (["account", "coming-soon", "store-review", "build-review", "content-survey", "live-ai", "germany-rating", "publishing"].includes(rule)
    && !scope.appId) return "Steam AppID를 입력하세요.";
  if (rule === "account") {
    if (scope.account === "unknown") return "초기 타이틀 대기 적용 여부를 확인하세요.";
    if (scope.account === "initial" && (fee === null || planned === null || planned - fee < 21 * day)) {
      return "수수료 결제 이후 21일이 지난 공개 예정 시점을 지정하세요.";
    }
  }
  if (rule === "coming-soon" && (coming === null || planned === null || planned - coming < 14 * day)) {
    return "공개 Coming Soon 게시 이후 14일이 지난 공개 예정 시점을 지정하세요.";
  }
  if (rule === "content-survey" && (scope.preGenerated === "unknown" || scope.liveGenerated === "unknown")) {
    return "사전 생성 및 실행 중 생성 두 항목을 확인하세요.";
  }
  if (rule === "publishing" && (!scope.regions || planned === null)) return "배포 지역 및 공개 예정 시점을 입력하세요.";
  if (rule === "germany-rating" && !scope.regions) return "독일을 포함한 배포 지역을 확인하세요.";
}

function assetHint(assets: SteamAssets) {
  if (assets.state === "missing") return "Unity 수록 목록을 포함한 Windows 빌드를 연결하세요.";
  if (assets.state === "unreadable") return "에셋 대장 기록을 읽을 수 없습니다. 대장 상태를 확인하세요.";
  if (assets.rows.some(row => row.status === "managed_missing" || row.status === "ambiguous")) return "연결할 수록 에셋의 대장 행을 확인하세요.";
  if (assets.rows.some(row => row.status === "lineage_incomplete")) return "리터치에서 원본까지 제작 경로를 확인할 수 없는 수록 에셋이 있습니다.";
  if (assets.rows.some(row => row.status === "mesh_review_pending")) return "수록 OBJ를 대장의 최신 메시 승인 기록과 대조하세요.";
  if (assets.rows.some(row => row.status === "superseded" || row.status === "rights_pending")) return "수록 에셋에 현재 승인본과 다른 버전 또는 상업 사용권 확인이 필요한 버전이 있습니다.";
}

export function steamCandidateView(candidate: SteamCandidate, playtests: SteamPlaytest[], buildLinked: boolean,
  rules = STEAM_RULES, assets = MISSING_STEAM_ASSETS, design: SteamCandidateView["design"] = {
    state: designRequired(candidate) ? "missing" : "legacy", canReview: false,
  }): SteamCandidateView {
  const checks = rules.map((rule): SteamCheck => {
    const { scope } = candidate;
    if (rule.id === "live-ai" && scope.liveGenerated === "no") return { ...rule, state: "na" };
    if (rule.id === "germany-rating" && scope.regions && scope.regions !== "GLOBAL" && !scope.regions.split(",").includes("DE")) {
      return { ...rule, state: "na" };
    }
    const decision = candidate.decisions.slice().reverse().find(item => item.rule === rule.id);
    if (rule.id === "live-ai" && scope.liveGenerated === "unknown") return { ...rule, decision, state: "blocked", hint: "실행 중 생성 사용 여부를 확인하세요." };
    const basis = rule.id === "rights" || rule.id === "content-survey" ? { assetReviewKey: reviewKey(rule, candidate, assets) } : {};
    const hint = reason(rule.id, scope) || (rule.id === "rights" ? assetHint(assets) : undefined);
    if (hint) return { ...rule, ...basis, decision, state: "blocked", hint };
    if (decision && decision.scopeKey !== reviewKey(rule, candidate, assets)) return { ...rule, ...basis, decision, state: "review", hint: "규정, 출시 범위 또는 에셋 대장 기록이 바뀌었습니다." };
    if (rule.id === "qa" && decision?.verdict === "pass" && !playtests.some(item => item.sessionId === decision.playtestId && item.capture === "player" && !item.truncated)) {
      return { ...rule, decision, state: "review", hint: "이 빌드의 직접 플레이 기록을 다시 연결하세요." };
    }
    return { ...rule, ...basis, decision, state: decision?.verdict === "pass" ? "pass" : decision?.verdict === "hold" ? "blocked" : "pending" };
  });
  const fee = kstInstant(candidate.scope.feePaidAt);
  const coming = kstInstant(candidate.scope.comingSoonAt);
  const limits = [
    ...(coming !== null ? [coming + 14 * day] : []),
    ...(candidate.scope.account === "initial" && fee !== null ? [fee + 21 * day] : []),
  ];
  const readyForApproval = buildLinked && (design.state === "legacy" || design.state === "current")
    && checks.every(check => check.state === "pass" || check.state === "na");
  const last = candidate.approvals[candidate.approvals.length - 1];
  return { ...candidate, checks, playtests, assets, design, buildLinked, minimumReleaseAt: limits.length ? Math.max(...limits) : null,
    readyForApproval, localApprovalCurrent: readyForApproval && last?.revision === candidate.revision && last.checklistKey === checklistKey(checks) };
}

export function checklistKey(checks: SteamCheck[]) {
  return digest(checks.map(check => [check.id, check.version, check.source?.url, check.source?.effectiveOn, check.state, check.decision?.scopeKey, check.decision?.at]));
}
