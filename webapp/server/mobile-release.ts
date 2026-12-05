import crypto from "node:crypto";
import { EMPTY_MOBILE_SCOPE, MOBILE_STAGE_LABELS, MOBILE_STORES, type MobileCandidate, type MobileCandidateView,
  type MobileCheck, type MobileMilestone, type MobilePolicy, type MobileScope, type MobileStore } from "../shared/mobile-release.ts";
import { kstInstant } from "./steam-release-rules.ts";

export class MobileReleaseError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const invalid = (message: string): never => { throw new MobileReleaseError(400, message); };
const conflict = (message: string): never => { throw new MobileReleaseError(409, message); };
const hash = (value: unknown) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const checkedOn = "2026-12-04";
type Condition = (scope: MobileScope) => boolean;
type Rule = MobilePolicy & {
  stores?: MobileStore[]; fields?: (keyof MobileScope)[]; relevant?: Condition; reason?: (scope: MobileScope) => string | undefined;
};
const rule = (fields: Omit<Rule, "edition" | "checkedOn">): Rule => ({ ...fields, edition: "2026-12-04.1", checkedOn: fields.url ? checkedOn : undefined });
const play = ["play"] as const;
const ios = ["ios"] as const;
const PLAY_RULES: Rule[] = [
  rule({ id: "play-api", stores: [...play], label: "휴대폰 대상 API", effective: "2026-08-31",
    guidance: "신규·업데이트 Android 휴대폰 후보의 AAB 대상 API와 서명된 후보 파일을 대조하세요.",
    url: "https://support.google.com/googleplay/android-developer/answer/11926878", fields: ["androidApi", "submissionDate"],
    reason: scope => scope.androidApi < 36 ? "Android 휴대폰 신규·업데이트 후보는 API 36 이상이어야 합니다." : undefined }),
  rule({ id: "play-closed", stores: [...play], label: "비공개 테스트·프로덕션 접근", fields: ["account", "closedTesters", "closedDays"],
    guidance: "대상 개인 계정은 지원자 12명 이상의 14일 연속 참여와 Play Console의 프로덕션 접근 결정을 확인하세요.",
    url: "https://support.google.com/googleplay/android-developer/answer/14151465",
    relevant: scope => scope.account === "unknown" || scope.account === "new-personal",
    reason: scope => scope.account === "unknown" ? "Play Console 계정 분류를 확인하세요."
      : scope.closedTesters < 12 || scope.closedDays < 14 ? "같은 12명 이상이 최소 14일 연속 참여했는지 확인하세요." : undefined }),
  rule({ id: "play-data", stores: [...play], label: "Data safety·개인정보", fields: ["runtimeAi", "aiPersonalData"],
    guidance: "서드파티 SDK의 수집·공유까지 포함한 Data safety 답안과 개인정보 처리방침을 후보의 동작과 대조하세요.",
    url: "https://support.google.com/googleplay/android-developer/answer/10787469" }),
  rule({ id: "play-age", stores: [...play], label: "콘텐츠 등급·대상 연령", fields: ["regions", "runtimeAi"],
    guidance: "실제 게임 내용으로 콘텐츠 등급 설문을 작성하고 대상 연령과 판매 국가에서 표시되는 등급을 확인하세요.",
    url: "https://support.google.com/googleplay/android-developer/answer/9859655" }),
  rule({ id: "play-ai", stores: [...play], label: "게임 실행 중 생성 AI", fields: ["runtimeAi"],
    guidance: "제한 콘텐츠 생성 방지와 앱을 벗어나지 않는 신고 기능을 테스트하고 처리 절차를 기록하세요.",
    url: "https://support.google.com/googleplay/android-developer/answer/13985936", relevant: scope => scope.runtimeAi !== "no",
    reason: scope => scope.runtimeAi === "unknown" ? "실행 중 콘텐츠 생성 기능 사용 여부를 확인하세요." : undefined }),
];
const IOS_RULES: Rule[] = [
  rule({ id: "ios-sdk", stores: [...ios], label: "Xcode·iOS SDK", effective: "2026-04-28", fields: ["xcode", "iosSdk"],
    guidance: "아카이브 빌드 설정에서 Xcode 26 이상과 iOS 26 SDK 이상을 확인하세요.",
    url: "https://developer.apple.com/support/upcoming-requirements/requirement-20260428a",
    reason: scope => scope.xcode < 26 || scope.iosSdk < 26 ? "Xcode와 iOS SDK가 각각 26 이상이어야 합니다." : undefined }),
  rule({ id: "ios-sdk-upcoming", stores: [...ios], label: "2027년 4월 예고 요건", effective: "2027년 4월 예정", fields: ["submissionDate", "iosSdk", "iosDeployment"],
    guidance: "Apple의 2027년 4월 예고는 iOS 27 SDK 이상과 배포 대상 iOS 15 이상을 명시합니다. 정확한 적용일은 제출 전에 다시 확인하세요.",
    url: "https://developer.apple.com/app-store/submitting/", relevant: scope => scope.submissionDate >= "2027-04-01",
    reason: scope => scope.iosSdk < 27 || scope.iosDeployment < 15 ? "예고된 iOS 27 SDK와 배포 대상 iOS 15 기준에 대한 대응이 필요합니다." : undefined }),
  rule({ id: "ios-beta", stores: [...ios], label: "TestFlight 외부 베타", fields: ["externalBeta"],
    guidance: "외부 그룹, 시험 빌드의 Beta App Review 상태와 실기기 시험 근거를 확인하세요.", url: "https://developer.apple.com/testflight/",
    relevant: scope => scope.externalBeta !== "no", reason: scope => scope.externalBeta === "unknown" ? "외부 TestFlight 진행 여부를 확인하세요." : undefined }),
  rule({ id: "ios-data", stores: [...ios], label: "앱 개인정보 표시", fields: ["aiPersonalData", "runtimeAi"],
    guidance: "외부 SDK를 포함한 개인정보 수집·공유 내역과 App Store Connect 개인정보 표시를 확인하세요.",
    url: "https://developer.apple.com/app-store/app-privacy-details/" }),
  rule({ id: "ios-age", stores: [...ios], label: "연령 등급 설문", fields: ["regions", "runtimeAi"],
    guidance: "현재 연령 등급 설문 항목과 지역별 등급을 앱의 실제 기능으로 검토하세요.",
    url: "https://developer.apple.com/help/app-store-connect/manage-app-information/set-an-app-age-rating/" }),
  rule({ id: "ios-ai-data", stores: [...ios], label: "제삼자 AI 개인정보 전달", fields: ["aiPersonalData"],
    guidance: "전달처를 사용자에게 밝히고 명시적 허가를 받는 화면과 동의 전 네트워크 동작을 확인하세요.",
    url: "https://developer.apple.com/app-store/review/guidelines/#privacy", relevant: scope => scope.aiPersonalData !== "no",
    reason: scope => scope.aiPersonalData === "unknown" ? "개인정보를 제삼자 AI에 전달하는지 확인하세요." : undefined }),
];
export const MOBILE_RULES: Rule[] = [
  rule({ id: "artifact", label: "후보 파일·식별자", fields: ["submissionDate", "regions", "account"],
    guidance: "빌드 담당자의 AAB 또는 iOS 아카이브 SHA-256, 앱 식별자와 제출 범위를 대조하세요.",
    reason: scope => !scope.appId || !scope.buildLabel || !scope.artifactSha256 || !scope.submissionDate || !scope.regions || scope.account === "unknown"
      ? "앱 ID, 빌드, 지문, 지역, 예정일과 계정 분류를 입력하세요." : undefined }),
  ...PLAY_RULES, ...IOS_RULES,
  rule({ id: "regional-pay", label: "스토어프런트별 결제", fields: ["billing", "regions"],
    guidance: "대체 결제나 외부 링크의 지역별 프로그램·등록·기술 요건과 사용자 안내를 확인하세요.",
    relevant: scope => scope.billing === "unknown" || scope.billing === "regional",
    reason: scope => scope.billing === "unknown" ? "디지털 상품 결제 구성을 확인하세요." : undefined }),
  rule({ id: "rights", label: "수록 에셋·사용권", fields: ["runtimeAi", "regions"],
    guidance: "모바일 수록 파일 목록과 에셋 대장의 승인본·리터치·AI 사용·상업 권리 근거를 대조하세요." }),
  rule({ id: "device-qa", label: "모바일 실기기 QA·출시 자료", fields: ["regions", "billing", "externalBeta"],
    guidance: "터치 조작, 작은 화면, 로딩·복구, 대상 언어, 상점 이미지와 심사 노트를 같은 후보로 확인하세요." }),
];

export function mobileText(value: unknown, label: string, max: number, optional = false) {
  if (typeof value !== "string" || value.length > max || (!optional && !value.trim()) || /[\0\uFFFD]/.test(value)
    || /(?:https?:\/\/\S*[?&](?:key|token|auth|code)=)|\b(?:sk-(?:proj-)?|ghp_|github_pat_|nvapi-|xox[baprs]-)[A-Za-z0-9_-]{12,}\b|authorization\s*[:=]\s*bearer/i.test(value)) {
    return invalid(label + " 입력을 확인하세요. 짧은 내부 참조와 설명만 보관합니다.");
  }
  return value.trim();
}
function enumValue<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) return invalid(label + "을 확인하세요.");
  return value as T;
}
function normalize(scope: unknown, store: MobileStore): MobileScope {
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) return invalid("모바일 후보 범위를 확인하세요.");
  const fields = scope as Record<keyof MobileScope, unknown>;
  const appId = mobileText(fields.appId, "앱 식별자", 120, true);
  const validAppId = store === "play" ? /^[a-zA-Z][a-zA-Z_0-9]*(\.[a-zA-Z][a-zA-Z_0-9]*)+$/ : /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/;
  if (appId && !validAppId.test(appId)) return invalid("스토어에서 사용할 앱 식별자를 확인하세요.");
  const artifactSha256 = mobileText(fields.artifactSha256, "후보 파일 SHA-256", 64, true).toLowerCase();
  if (artifactSha256 && !/^[a-f0-9]{64}$/.test(artifactSha256)) return invalid("후보 파일 SHA-256은 16진수 64자리입니다.");
  const rawRegions = mobileText(fields.regions, "판매 지역", 128, true).replace(/\s/g, "").toUpperCase();
  if (rawRegions && rawRegions !== "GLOBAL" && !/^[A-Z]{2}(,[A-Z]{2})*$/.test(rawRegions)) return invalid("판매 지역은 GLOBAL 또는 KR,US처럼 입력하세요.");
  const regions = [...new Set(rawRegions.split(","))].sort().join(",");
  const submissionDate = mobileText(fields.submissionDate, "제출 예정일", 10, true);
  if (submissionDate && kstInstant(submissionDate + "T12:00") === null) return invalid("제출 예정일을 확인하세요.");
  const account = store === "play"
    ? enumValue(fields.account, ["unknown", "organization", "new-personal", "existing-personal"], "Google Play 계정")
    : enumValue(fields.account, ["unknown", "organization", "personal"], "Apple 계정");
  const answer = (field: "runtimeAi" | "aiPersonalData" | "externalBeta") => enumValue(fields[field], ["unknown", "yes", "no"], "사용 범위");
  const number = (key: keyof MobileScope, maximum: number) => {
    const raw = fields[key];
    if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0 || raw > maximum) return invalid("숫자로 입력한 빌드·시험 값을 확인하세요.");
    return raw;
  };
  const android = store === "play";
  return { ...EMPTY_MOBILE_SCOPE, appId, artifactSha256, regions, submissionDate, account,
    buildLabel: mobileText(fields.buildLabel, "빌드 라벨", 160, true), billing: enumValue(fields.billing, ["unknown", "none", "store", "regional"], "결제 구성"),
    runtimeAi: answer("runtimeAi"), aiPersonalData: answer("aiPersonalData"),
    ...(android ? { androidApi: number("androidApi", 100), closedTesters: number("closedTesters", 10_000), closedDays: number("closedDays", 5_000) }
      : { xcode: number("xcode", 100), iosSdk: number("iosSdk", 100), iosDeployment: number("iosDeployment", 100), externalBeta: answer("externalBeta") }),
  };
}

function ruleKey(def: Rule, candidate: MobileCandidate) {
  const scope = candidate.scope;
  return hash([def.id, def.edition, def.url, def.effective, candidate.store, scope.appId, scope.buildLabel, scope.artifactSha256,
    def.fields?.map(key => [key, scope[key]])]);
}
function currentKey(view: MobileCandidateView) {
  return hash([view.store, view.mode, view.scope, view.checks.map(item => [item.id, item.edition, item.state, item.last?.key, item.last?.at])]);
}
export function mobileCandidateView(candidate: MobileCandidate, rules = MOBILE_RULES): MobileCandidateView {
  const checks = rules.filter(item => !item.stores || item.stores.includes(candidate.store)).map((item): MobileCheck => {
    const { stores, fields, relevant, reason, ...policy } = item;
    if (relevant && !relevant(candidate.scope)) return { ...policy, state: "na" };
    let display = policy;
    if (item.id === "regional-pay") display = { ...policy, checkedOn, url: candidate.store === "play"
      ? "https://support.google.com/googleplay/android-developer/answer/9858738" : "https://developer.apple.com/app-store/review/guidelines/#payments" };
    const last = candidate.reviews.filter(review => review.id === item.id).at(-1);
    const blocked = reason?.(candidate.scope);
    if (blocked) return { ...display, state: "blocked", reason: blocked, last };
    if (!last) return { ...display, state: "pending" };
    if (last.key !== ruleKey(item, candidate)) return { ...display, state: "review", reason: "후보 범위 또는 적용 규정이 변경됐습니다.", last };
    return { ...display, state: last.result === "pass" ? "pass" : "blocked", last };
  });
  const view: MobileCandidateView = { ...candidate, checks, ready: checks.every(check => check.state === "pass" || check.state === "na") };
  const last = candidate.milestones.at(-1);
  if (view.ready && last?.reviewKey === currentKey(view)) view.currentStage = last.stage;
  return view;
}

export function createMobileCandidate(input: Record<string, unknown>, id: string, now: number): MobileCandidate {
  return { schema: 1, id, revision: 0, store: enumValue(input.store, ["play", "ios"], "대상 스토어"),
    mode: enumValue(input.mode, ["team", "test"], "후보 유형"), createdAt: now, scope: EMPTY_MOBILE_SCOPE, reviews: [], milestones: [] };
}
export function updateMobileCandidate(current: MobileCandidate, input: Record<string, unknown>, now: number): MobileCandidate {
  if (input.revision !== current.revision) return conflict("다른 변경이 저장됐습니다. 후보를 다시 읽으세요.");
  const next = { ...current, revision: current.revision + 1 };
  if (input.action === "scope") {
    next.scope = normalize(input.scope, current.store);
    return hash(next.scope) === hash(current.scope) ? current : next;
  }
  const model = mobileCandidateView(current);
  const evidence = mobileText(input.evidence, "확인 근거", 1200), reviewer = mobileText(input.reviewer, "검토자", 64);
  if (input.action === "review") {
    const check = model.checks.find(item => item.id === input.rule);
    const rule = MOBILE_RULES.find(item => item.id === input.rule);
    const result = enumValue(input.result, ["pass", "hold"], "팀 확인 또는 보류");
    if (!check || !rule || check.state === "na") return conflict("이 후보에 적용되는 검토 항목을 선택하세요.");
    if (result === "pass" && check.state === "blocked" && check.reason) return conflict(check.reason);
    if (current.reviews.length >= 400) return conflict("후보 검토 기록이 저장 한도에 도달했습니다.");
    const { appId, buildLabel, artifactSha256 } = current.scope;
    next.reviews = [...current.reviews, { id: rule.id, key: ruleKey(rule, current), build: { appId, buildLabel, artifactSha256 }, result, reviewer, evidence, at: now }];
  } else if (input.action === "milestone") {
    if (!model.ready) return conflict("적용되는 검토 항목을 먼저 확인하세요.");
    const stage = enumValue(input.stage, ["internal", "submitted", "returned", "approved"], "스토어 진행 상태");
    const prior: Record<MobileMilestone["stage"], (MobileMilestone["stage"] | undefined)[]> = {
      internal: [undefined, "returned"], submitted: ["internal"], returned: ["submitted"], approved: ["submitted"],
    };
    if (!prior[stage].includes(model.currentStage)) return conflict("현재 후보와 승인 이력에 맞는 진행 상태를 선택하세요.");
    if (current.milestones.length >= 80) return conflict("스토어 진행 기록이 저장 한도에 도달했습니다.");
    const { appId, buildLabel, submissionDate, regions, artifactSha256 } = current.scope;
    next.milestones = [...current.milestones, { stage, reviewer, evidence, at: now, reviewKey: currentKey(model), buildSha256: artifactSha256,
      scope: { appId, buildLabel, submissionDate, regions } }];
  } else return invalid("지원하는 모바일 검토 작업을 선택하세요.");
  return next;
}

const plain = (value: string) => value.replace(/[<>&\[\]`*_\\]/g, "\\$&").replace(/\s+/g, " ");
export function mobileReleaseMarkdown(view: MobileCandidateView) {
  const scope = view.scope;
  const labels = { pending: "확인 대기", blocked: "보류", review: "재검토", pass: "팀 확인", na: "범위 제외" };
  const rows = ["# 모바일 스토어 출시 검토", "", view.mode === "test" ? "**시험 기록**" : "**담당자 검토 기록**", "",
    `- ${MOBILE_STORES[view.store]} · ${plain(scope.appId)} · ${plain(scope.buildLabel)}`, `- 담당자 입력 파일 SHA-256 · ${scope.artifactSha256 || "미등록"}`,
    `- 예정일 ${scope.submissionDate || "미정"} · 지역 ${scope.regions || "미정"} · 개정 ${view.revision}`,
    `- 현재 진행 · ${view.currentStage ? MOBILE_STAGE_LABELS[view.currentStage] : "근거 확인 대기"}`];
  for (const check of view.checks) {
    rows.push("", `## ${check.label} · ${labels[check.state]}`, "", check.guidance);
    if (check.reason) rows.push(check.reason);
    if (check.url) rows.push(`[공식 출처](${check.url}) · 확인 ${check.checkedOn}${check.effective ? " · " + check.effective : ""}`);
    if (check.last) rows.push(`- 마지막 기록 ${plain(check.last.reviewer)} · ${plain(check.last.evidence)}`);
  }
  rows.push("", "## 항목별 검토 이력");
  for (const review of view.reviews) {
    const label = view.checks.find(check => check.id === review.id)?.label ?? review.id;
    rows.push(`- ${plain(label)} · ${review.result === "pass" ? "팀 확인" : "보류"} · ${new Date(review.at).toISOString()} · ${plain(review.reviewer)} · ${plain(review.evidence)}`);
    rows.push(review.build
      ? `  - 당시 빌드 · ${plain(review.build.appId || "앱 ID 미등록")} · ${plain(review.build.buildLabel || "라벨 미등록")} · SHA-256 ${review.build.artifactSha256 || "미등록"}`
      : "  - 당시 빌드 정보 미기록");
  }
  rows.push("", "## 확인 이력");
  for (const log of view.milestones) {
    rows.push(`- ${MOBILE_STAGE_LABELS[log.stage]} · ${new Date(log.at).toISOString()} · ${plain(log.reviewer)} · ${plain(log.evidence)} · ${log.buildSha256}`);
    if (log.scope) rows.push(`  - ${plain(log.scope.appId)} · ${plain(log.scope.buildLabel)} · 당시 제출 예정 ${log.scope.submissionDate} · 지역 ${log.scope.regions}`);
  }
  return rows.join("\n") + "\n";
}
