import crypto from "node:crypto";
import { STEAM_SALES_REPORT_MAX_BYTES, currentSteamSales, firstSteamSaleSummary, STEAM_OPERATIONS_SOURCES,
  type SteamOperations, type SteamPublication, type SteamSalesSlice, type SteamStatement } from "../shared/steam-operations.ts";
import type { SteamCandidateView } from "../shared/steam-release.ts";
import { kstInstant } from "./steam-release-rules.ts";

export class SteamOperationsError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const invalid = (message: string): never => { throw new SteamOperationsError(400, message); };
const conflict = (message: string): never => { throw new SteamOperationsError(409, message); };
const sha = (raw: string) => crypto.createHash("sha256").update(raw, "utf8").digest("hex");

function safeEvidence(input: Record<string, unknown>) {
  const read = (value: unknown, label: string, max: number) => {
    if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f\uFFFD]/.test(value)
      || /(?:https?:\/\/\S*[?&](?:key|token|auth|code)=)|\b(?:sk-(?:proj-)?|ghp_|github_pat_|nvapi-|xox[baprs]-)[A-Za-z0-9_-]{12,}\b|authorization\s*[:=]\s*bearer/i.test(value)) {
      return invalid(label + "에는 짧은 이름이나 참조 번호만 입력하세요.");
    }
    return value.trim();
  };
  return { reviewer: read(input.reviewer, "담당자", 64), reference: read(input.reference, "근거 위치", 240) };
}

function numericId(value: unknown): string {
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : "";
  return /^[1-9]\d{0,9}$/.test(id) && Number(id) <= 4_294_967_295 ? id : "";
}

function digits(value: unknown, signed = false): number {
  const integer = typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
  if (!/^-?(?:0|[1-9]\d{0,14})$/.test(integer)) return invalid("Steam 보고서의 단위·가격을 확인하세요.");
  const result = Number(integer);
  if (!signed && result < 0) return invalid("Steam 보고서의 판매 단위·가격이 음수입니다.");
  return result;
}

const pacificCalendar = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
});
export function pacificDay(at: number) {
  const parts = Object.fromEntries(pacificCalendar.formatToParts(at).map(part => [part.type, part.value]));
  return [parts.year, parts.month, parts.day].join("-");
}
function reportDay(value: unknown) {
  if (typeof value !== "string") return "";
  const day = /^\d{8}$/.test(value) ? value.slice(0, 4) + "-" + value.slice(4, 6) + "-" + value.slice(6) : value.replace(/\//g, "-");
  return kstInstant(day + "T12:00") === null ? "" : day;
}

export function checkSteamPublication(input: Record<string, unknown>, candidate: SteamCandidateView, now: number): SteamPublication {
  const approval = candidate.approvals.at(-1);
  if (!candidate.localApprovalCurrent || !approval || !candidate.scope.appId) {
    return conflict("해당 빌드의 팀 내부 승인을 먼저 기록하세요.");
  }
  const { mode, releasedAt } = input;
  const packageId = numericId(input.packageId), partnerId = numericId(input.partnerId), steamBuildId = numericId(input.steamBuildId);
  if (!packageId || !partnerId || !steamBuildId || (mode !== "store" && mode !== "test") || typeof releasedAt !== "string") {
    return invalid("공개 시각과 Steam BuildID·유료 PackageID·PartnerID를 확인하세요.");
  }
  const instant = kstInstant(releasedAt);
  if (instant === null || instant > now || instant + 60_000 <= approval.at
    || (candidate.minimumReleaseAt !== null && instant < candidate.minimumReleaseAt) || input.confirmed !== true) {
    return invalid("팀 승인과 일정 조건을 충족한 실제 공개 시각 및 배포 근거를 확인하세요.");
  }
  return { mode, appId: candidate.scope.appId, packageId, partnerId, steamBuildId, buildGuid: candidate.build.buildGuid,
    zipSha256: candidate.build.bundle.sha256, approvalRevision: approval.revision, checklistKey: approval.checklistKey,
    releasedAt, releasedOnPacific: pacificDay(instant), ...safeEvidence(input), recordedAt: now };
}

function priceUsd(amount: unknown, precision: number) {
  if (typeof amount !== "string") return invalid("USD 금액은 보고서에 표시된 소수로 입력하세요.");
  const parts = /^(0|[1-9]\d{0,10})(?:\.(\d{1,4}))?$/.exec(amount);
  if (!parts || (parts[2]?.length ?? 0) > precision) return invalid("USD 금액과 소수 자릿수를 확인하세요.");
  return BigInt(parts[1] + (parts[2] ?? "").padEnd(precision, "0"));
}
function usd(units: bigint, precision: number) {
  const span = 10n ** BigInt(precision);
  return (units / span).toString() + "." + (units % span).toString().padStart(precision, "0");
}

export function parseSteamSalesReport(raw: unknown, published: SteamPublication, date: unknown, now: number): SteamSalesSlice {
  const pages = Array.isArray(raw) ? raw : [raw];
  if (!pages.length || pages.some(page => typeof page !== "string" || page.includes("\uFFFD")) ||
      pages.reduce((bytes,page) => bytes + Buffer.byteLength(page, "utf8"), 0) > STEAM_SALES_REPORT_MAX_BYTES) {
    return invalid("UTF-8 GetDetailedSales JSON 파일은 1 MiB까지 읽을 수 있습니다.");
  }
  if (typeof date !== "string" || date !== reportDay(date) || date < published.releasedOnPacific || date > pacificDay(now)) {
    return invalid("공개일 이후의 Steam 보고 일자(태평양 시간)를 확인하세요.");
  }
  let batches: unknown[];
  try { batches = pages.map(page => JSON.parse(page.replace(/^\uFEFF/, ""))?.response?.results); }
  catch { return invalid("GetDetailedSales JSON 응답을 읽을 수 없습니다."); }
  if (!batches.every(Array.isArray) || batches.reduce((sum, batch) => sum + batch.length, 0) > 20_000) return invalid("Steam 보고서의 response.results 배열을 확인하세요.");
  const rows = batches.flat();
  let paidUnits = 0, returnedUnits = 0, gross = 0n;
  const keys = new Set<string>();
  for (const entry of rows) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return invalid("Steam 보고서의 행 구조를 확인하세요.");
    if (entry.line_item_type !== "Package" || entry.package_sale_type !== "Steam"
      || numericId(entry.packageid) !== published.packageId || numericId(entry.primary_appid) !== published.appId
      || numericId(entry.partnerid) !== published.partnerId) continue;
    if ([entry.bundleid, entry.view_grant_partnerid].some(value => value !== undefined && value !== null && value !== 0 && value !== "0")) continue;
    if (reportDay(entry.date) !== date) continue;
    const price = digits(entry.sale_price);
    if (price === 0) continue;
    const key = JSON.stringify([entry.platform || "", entry.country_code || "", String(entry.base_price ?? 0),
      price, entry.currency || "", String(entry.combined_discount_id ?? 0)]);
    if (keys.has(key)) return invalid("같은 Steam 판매 행이 중복되었습니다. 원본 응답을 확인하세요.");
    keys.add(key);
    const sold = digits(entry.gross_units_sold), returned = Math.abs(digits(entry.gross_units_returned, true));
    const grossSale = priceUsd(entry.gross_sales_usd, 4);
    if ((sold > 0) !== (grossSale > 0n)) return invalid("판매 수량과 매출이 일치하지 않는 보고서 행이 있습니다.");
    paidUnits += sold;
    returnedUnits += returned;
    gross += grossSale;
  }
  if (keys.size === 0) return invalid("해당 날짜, 판매 계정, AppID와 유료 패키지에 맞는 Steam 행이 없습니다.");
  if (!Number.isSafeInteger(paidUnits) || !Number.isSafeInteger(returnedUnits)) return invalid("판매 또는 환불 수량 합계를 확인하세요.");
  const sourceSha256 = pages.length === 1 ? sha(pages[0]) : sha(JSON.stringify(pages.map(page => sha(page)).sort()));
  return { date, sourceSha256, ...(pages.length > 1 ? { sourceFileCount: pages.length } : {}), matchedRows: keys.size, paidUnits, returnedUnits, grossSalesUsd: usd(gross, 4) };
}

export function previewSteamSales(raw: unknown, publication: SteamPublication, date: unknown, now: number, sales: SteamOperations["sales"] = []) {
  const report = parseSteamSalesReport(raw, publication, date, now);
  const history = sales.filter(entry => entry.date === report.date);
  const previous = history.at(-1);
  // 같은 파일의 저장 재시도는 처음 확인한 미리보기로도 처리한다.
  const baseline = previous?.sourceSha256 === report.sourceSha256 ? history.slice(0, -1) : history;
  const previewSha256 = sha(JSON.stringify([publication.mode, publication.appId, publication.partnerId,
    publication.packageId, publication.steamBuildId, publication.buildGuid, publication.zipSha256,
    publication.approvalRevision, publication.checklistKey, publication.releasedAt, baseline.length, baseline.at(-1)?.sourceSha256, report]));
  return { ...report, previewSha256, previous };
}

export function recordSteamOperations(input: Record<string, unknown>, operations: SteamOperations, now: number): SteamOperations {
  if (input.action === "sales-record") {
    const { previewSha256, previous, ...report } = previewSteamSales(input.report, operations.publication, input.date, now, operations.sales);
    if (input.confirmed !== true || input.previewSha256 !== previewSha256) {
      return invalid("이 출시 후보와 보고 일자의 원본 파일을 다시 미리 보고 저장하세요.");
    }
    if (previous?.sourceSha256 === report.sourceSha256) return operations;
    if (operations.sales.length >= 180) return conflict("이 후보의 판매 기록이 저장 한도에 도달했습니다.");
    return { ...operations, sales: [...operations.sales, { ...report, ...safeEvidence(input), recordedAt: now }] };
  }
  if (input.action === "statement-record") {
    const { month, status } = input;
    if (typeof month !== "string" || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)
      || month < operations.publication.releasedOnPacific.slice(0, 7) || month >= pacificDay(now).slice(0, 7)
      || (status !== "reported" && status !== "received") || input.confirmed !== true) {
      return invalid("종료된 판매 월, 정산 상태와 확인 근거를 입력하세요.");
    }
    const statement: SteamStatement = { month, status, amountUsd: usd(priceUsd(input.amountUsd, 2), 2), ...safeEvidence(input), recordedAt: now };
    if (status === "received" && statement.amountUsd === "0.00") return invalid("입금 확인에는 실제 수령액을 입력하세요.");
    if (operations.statements.length >= 60) return conflict("이 후보의 정산 기록이 저장 한도에 도달했습니다.");
    return { ...operations, statements: [...operations.statements, statement] };
  }
  return invalid("지원하는 판매·정산 작업을 확인하세요.");
}

export function steamOperationsMarkdown(record: SteamOperations, linked = true) {
  const pub = record.publication;
  const escape = (text: string) => text.replace(/[<>&\[\]`*_\\]/g, "\\$&");
  const current = currentSteamSales(record.sales);
  const latest = new Set(current);
  const superseded = record.sales.filter(entry => !latest.has(entry));
  const salesLine = (entry: SteamOperations["sales"][number]) => "- " + entry.date + " · 등록 파일 기준 판매 " + entry.paidUnits + " · 환불 "
    + entry.returnedUnits + " · 총매출 USD " + entry.grossSalesUsd + " · " + escape(entry.reviewer)
    + " · " + escape(entry.reference) + (entry.sourceFileCount ? " · 파일 " + entry.sourceFileCount + "개 묶음 SHA-256 " : " · 원본 SHA-256 ") + entry.sourceSha256;
  return [
    "# Steam 판매와 정산 검토", "", pub.mode === "test" ? "**시험 기록**" : "**담당자가 조회한 자료**",
    "", "- AppID " + pub.appId + " · PackageID " + pub.packageId + " · Steam BuildID " + pub.steamBuildId,
    "판매 수량은 해당 패키지의 태평양 날짜별 합계입니다. 아래 빌드는 담당자가 공개 기록에 연결한 빌드입니다.",
    "- Windows 빌드 " + pub.buildGuid, "- ZIP SHA-256 " + pub.zipSha256, "- 출시 승인 개정 " + pub.approvalRevision,
    "- 공개 시각 " + pub.releasedAt.replace("T", " ") + " KST · " + escape(pub.reviewer) + " · " + escape(pub.reference),
    "- " + firstSteamSaleSummary(pub, current, linked),
    "", "## 날짜별 최신 판매·환불 (PT)",
    ...(current.length ? current.map(salesLine) : ["- 판매 자료 없음"]),
    ...(superseded.length ? ["", "## 정정 전 자료 (집계 제외)", ...superseded.map(salesLine)] : []),
    "", "## 월별 정산과 입금 확인",
    ...(record.statements.length ? record.statements.map(entry => "- " + entry.month + " · " + (entry.status === "received" ? "입금 확인" : "정산 보고 확인")
      + " · USD " + entry.amountUsd + " · " + escape(entry.reviewer) + " · " + escape(entry.reference)) : ["- 정산 자료 없음"]),
    "", "[Steamworks 판매와 정산](" + STEAM_OPERATIONS_SOURCES.reporting + ")",
  ].join("\n") + "\n";
}
