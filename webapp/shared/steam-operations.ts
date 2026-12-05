export const STEAM_SALES_REPORT_MAX_BYTES = 1024 * 1024;

export const STEAM_OPERATIONS_SOURCES = {
  reporting: "https://partner.steamgames.com/doc/finance/payments_salesreporting",
  detailedSales: "https://partner.steamgames.com/doc/webapi/IPartnerFinancialsService",
  refunds: "https://partner.steamgames.com/doc/finance/refunds",
};

export type SteamPublication = {
  mode: "store" | "test";
  appId: string; packageId: string; partnerId: string; steamBuildId: string; buildGuid: string; zipSha256: string;
  approvalRevision: number; checklistKey: string; releasedAt: string; releasedOnPacific: string;
  reviewer: string; reference: string; recordedAt: number;
};
export type SteamSalesSlice = {
  date: string; sourceSha256: string; sourceFileCount?: number; matchedRows: number; paidUnits: number; returnedUnits: number; grossSalesUsd: string;
};
export type SteamSalesObservation = SteamSalesSlice & { reviewer: string; reference: string; recordedAt: number };
export type SteamStatement = {
  month: string; status: "reported" | "received"; amountUsd: string; reviewer: string; reference: string; recordedAt: number;
};
export type SteamOperations = {
  schema: 1; publication: SteamPublication; sales: SteamSalesObservation[]; statements: SteamStatement[];
};

export function currentSteamSales(records: SteamSalesObservation[]) {
  const byDay = new Map(records.map(entry => [entry.date, entry]));
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function firstSteamSaleSummary(publication: SteamPublication, daily: ReturnType<typeof currentSteamSales>, linked = true) {
  if (!linked) return "원본 후보의 보관 기록 · 현재 프로젝트의 빌드·AppID 연결을 확인할 수 없어 첫 유료 거래 판정을 보류합니다.";
  const first = daily.find(entry => entry.paidUnits > 0);
  if (!first) return "유료 거래 확인 대기";
  const dayMs = 86_400_000;
  const start = Date.parse(publication.releasedOnPacific);
  const earlier = daily.filter(entry => entry.date >= publication.releasedOnPacific && entry.date < first.date);
  const missing = (Date.parse(first.date) - start) / dayMs - earlier.length;
  const label = publication.mode === "test" ? "시험용 유료 행 확인일" : "담당자가 확인한 가장 이른 유료 판매일";
  let text = `${label} · ${first.date} PT · 등록 파일에서 판매 ${first.paidUnits}개 · 환불 ${first.returnedUnits}개`;
  if (missing > 0) {
    let next = start;
    for (const entry of earlier) {
      if (Date.parse(entry.date) !== next) break;
      next += dayMs;
    }
    text += ` · 앞선 일별 자료 ${missing}일 미등록 (첫 누락 ${new Date(next).toISOString().slice(0, 10)} PT)`;
  }
  return text;
}
