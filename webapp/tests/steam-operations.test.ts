import { describe, expect, it } from "vitest";
import { checkSteamPublication, pacificDay, parseSteamSalesReport, previewSteamSales, recordSteamOperations, steamOperationsMarkdown } from "../server/steam-operations";
import { INITIAL_STEAM_SCOPE, type SteamCandidateView } from "../shared/steam-release";
import { currentSteamSales, type SteamOperations } from "../shared/steam-operations";

const now = Date.parse("2026-12-03T10:30:00Z");
const approvalAt = Date.parse("2026-11-19T16:00:00+09:00");
const releasedAt = "2026-11-20T10:30";
const input = { mode: "test", packageId: "123", partnerId: "456", steamBuildId: "321", reviewer: "시험 담당",
  reference: "격리 검증 배포표", releasedAt, confirmed: true };
const candidate: SteamCandidateView = {
  schema: 1, id: "ea7f1e3d-3815-49b9-9c55-773778127d89", revision: 1, createdAt: 1, verifiedAt: 2,
  scope: { ...INITIAL_STEAM_SCOPE, appId: "999" },
  build: { jobId: "ea7f1e3d-3815-49b9-9c55-773778127d89", buildGuid: "a".repeat(32),
    sourceSha256: "b".repeat(64), playerDataSha256: "c".repeat(64), bundle: { sha256: "d".repeat(64), bytes: 100, fileCount: 2 }, createdAt: 1 },
  decisions: [], approvals: [{ reviewer: "시험 담당", note: "격리 내부 승인", at: approvalAt, revision: 1, checklistKey: "e".repeat(64) }],
  checks: [], assets: { state: "available", rows: [] }, playtests: [], buildLinked: true,
  minimumReleaseAt: approvalAt, readyForApproval: true, localApprovalCurrent: true,
};
const publication = checkSteamPublication(input, candidate, now);
const row = {
  partnerid: "456", date: "2026/11/20", line_item_type: "Package", packageid: 123, package_sale_type: "Steam", primary_appid: 999,
  platform: "Windows", country_code: "US", base_price: "1999", sale_price: "1999", currency: "USD",
  gross_units_sold: 2, gross_units_returned: -1, gross_sales_usd: "39.9800",
};
const wrap = (...rows: unknown[]) => JSON.stringify({ response: { results: rows, package_info: [{ packageid: 333, name: "비공개 부가 정보" }] } });

describe("Steam 공개와 판매 증빙", () => {
  it("가장 이른 유료 행보다 앞선 보고 날짜의 공백과 당일 환불을 함께 표시한다", () => {
    const slice = (date: string, sold: number) => ({
      ...parseSteamSalesReport(wrap({ ...row, date: date.replaceAll("-", "/"), gross_units_sold: sold,
        gross_sales_usd: sold ? "19.9900" : "0.0000" }), publication, date, now),
      reviewer: "시험 담당", reference: "시험 보고서", recordedAt: now,
    });
    const first = slice("2026-11-22", 1);
    const zero = slice("2026-11-19", 0);
    const ops = { schema: 1 as const, publication, sales: [first, zero, zero], statements: [] };
    const report = steamOperationsMarkdown(ops);
    expect(report).toContain("시험용 유료 행 확인일 · 2026-11-22 PT · 등록 파일에서 판매 1개 · 환불 1개");
    expect(report).toContain("앞선 일별 자료 2일 미등록 (첫 누락 2026-11-20 PT)");
    ops.sales.push(slice("2026-11-20", 0), slice("2026-11-21", 0));
    expect(steamOperationsMarkdown(ops)).not.toContain("미등록");
    ops.sales.push(slice("2026-11-22", 0));
    expect(steamOperationsMarkdown(ops)).toContain("유료 거래 확인 대기");
  });
  it("팀 승인과 ZIP에 실제 공개 근거를 고정하고 공개일을 태평양 시간으로 변환한다", () => {
    expect(publication).toMatchObject({ appId: "999", steamBuildId: "321", zipSha256: "d".repeat(64), approvalRevision: 1, releasedOnPacific: "2026-11-19" });
    expect(pacificDay(Date.parse("2026-10-14T06:59:00Z"))).toBe("2026-10-13");
    expect(pacificDay(Date.parse("2026-11-14T07:59:00Z"))).toBe("2026-11-13");
    expect(() => checkSteamPublication(input, { ...candidate, localApprovalCurrent: false }, now)).toThrow("내부 승인");
    expect(() => checkSteamPublication({ ...input, releasedAt: "2026-11-18T10:00" }, candidate, now)).toThrow("공개 시각");
    expect(() => checkSteamPublication({ ...input, releasedAt: "2026-12-04T10:00" }, candidate, now)).toThrow("공개 시각");
  });

  it("판매 Package 행만 대조하고 무료·키·번들·다른 AppID나 계정·다른 날짜를 제외한다", () => {
    const raw = wrap(row, { ...row, date: "20261120", country_code: "KR", currency: "KRW", gross_units_sold: 1,
      gross_units_returned: 0, gross_sales_usd: "1.0001" }, { ...row, package_sale_type: "Retail" },
    { ...row, sale_price: "0" }, { ...row, bundleid: 42 }, { ...row, primary_appid: 42 }, { ...row, partnerid: 42 },
    { ...row, line_item_type: "MicroTxn" }, { ...row, date: "2026/11/21" });
    expect(parseSteamSalesReport(raw, publication, "2026-11-20", now)).toMatchObject({
      matchedRows: 2, paidUnits: 3, returnedUnits: 1, grossSalesUsd: "40.9801",
    });
    expect(() => parseSteamSalesReport(wrap(row, row), publication, "2026-11-20", now)).toThrow("중복");
    expect(() => parseSteamSalesReport(wrap(row), publication, "2026-11-18", now)).toThrow("태평양");
    expect(() => parseSteamSalesReport(wrap({ ...row, gross_sales_usd: "0.0000" }), publication, "2026-11-20", now)).toThrow("일치");
  });

  it("같은 날의 여러 페이지를 합치고 파일 순서에 관계없이 같은 근거로 재조회한다", () => {
    const pages = [wrap(row), wrap({...row,country_code:"JP"}, {...row,primary_appid:42})];
    const date = "2026-11-20";
    const joined = previewSteamSales(pages,publication,date,now);
    expect(joined).toMatchObject({matchedRows:2, paidUnits:4, returnedUnits:2,grossSalesUsd:"79.9600"});
    expect(previewSteamSales([...pages].reverse(),publication,date,now)).toEqual(joined);
    expect(() => previewSteamSales([pages[0],pages[0]],publication,date,now)).toThrow("중복");
    const ops: SteamOperations = {schema:1,publication,sales:[],statements:[]};
    const saved = recordSteamOperations({...input,action:"sales-record",report:pages,date,previewSha256:joined.previewSha256},ops,now);
    expect(steamOperationsMarkdown(saved)).toContain("시험용 유료 행 확인일");
    expect(steamOperationsMarkdown(saved)).toContain("파일 2개 묶음 SHA-256 " + joined.sourceSha256);
  });
  it("같은 파일의 유료 행을 다른 날짜나 시험·상점 공개 기록에 잘못 연결하지 않는다", () => {
    const raw = wrap(row, { ...row, date: "2026/11/21", gross_units_sold: 0, gross_units_returned: 0, gross_sales_usd: "0.0000" });
    const preview = previewSteamSales(raw, publication, "2026-11-21", now);
    expect(preview.paidUnits).toBe(0);
    const operations: SteamOperations = { schema: 1, publication, sales: [], statements: [] };
    const command = { ...input, action: "sales-record", report: raw, date: preview.date, previewSha256: preview.previewSha256 };
    expect(() => recordSteamOperations({ ...command, date: "2026-11-20" }, operations, now)).toThrow("미리");
    expect(() => recordSteamOperations(command, { ...operations, publication: { ...publication, mode: "store" } }, now)).toThrow("미리");
    for (const change of [
      { approvalRevision: publication.approvalRevision + 1 },
      { buildGuid: "f".repeat(32) },
      { releasedAt: "2026-11-20T10:45" },
    ]) {
      expect(() => recordSteamOperations(command, { ...operations, publication: { ...publication, ...change } }, now)).toThrow("미리");
    }
    expect(recordSteamOperations(command, operations, now).sales[0].paidUnits).toBe(0);
  });

  it("원본 파일을 대조하고 날짜별 수정과 월별 정산을 분리해 보존한다", () => {
    const raw = wrap(row), date = "2026-11-20";
    const parsed = previewSteamSales(raw, publication, date, now);
    const operations: SteamOperations = { schema: 1, publication, sales: [], statements: [] };
    const command = { ...input, action: "sales-record", date, report: raw, previewSha256: parsed.previewSha256 };
    expect(() => recordSteamOperations({ ...command, previewSha256: "0".repeat(64) }, operations, now)).toThrow("미리");
    const after = recordSteamOperations(command, operations, now);
    expect(recordSteamOperations(command, after, now)).toBe(after);
    const correction = wrap({ ...row, gross_units_sold: 0, gross_units_returned: -2, gross_sales_usd: "0.0000" });
    const stale = previewSteamSales(correction, publication, date, now).previewSha256;
    expect(() => recordSteamOperations({ ...command, report: correction, previewSha256: stale }, after, now)).toThrow("미리");
    const checked = previewSteamSales(correction, publication, date, now, after.sales);
    expect(checked.previous?.paidUnits).toBe(2);
    const amended = recordSteamOperations({ ...command, report: correction,
      previewSha256: checked.previewSha256 }, after, now);
    expect(amended.sales).toHaveLength(2);
    expect(currentSteamSales(amended.sales)[0]).toMatchObject({ paidUnits: 0, returnedUnits: 2 });
    const dailyMarkdown = steamOperationsMarkdown(after);
    expect(dailyMarkdown).toContain("시험용 유료 행 확인일");
    expect(dailyMarkdown).not.toContain("비공개 부가 정보");
    const monthly = { ...input, action: "statement-record", month: "2026-11", status: "reported", amountUsd: "12.05" };
    const finished = recordSteamOperations(monthly, amended, now);
    expect(finished.statements[0]).toMatchObject({ status: "reported", amountUsd: "12.05" });
    const [currentReport, oldReports] = steamOperationsMarkdown(finished).split("## 정정 전 자료 (집계 제외)");
    expect(currentReport).toContain("유료 거래 확인 대기");
    expect(currentReport).toContain("판매 0 · 환불 2");
    expect(currentReport).not.toContain(parsed.sourceSha256);
    expect(oldReports).toContain(parsed.sourceSha256);
    expect(() => recordSteamOperations({ ...monthly, month: "2026-12" }, amended, now)).toThrow("종료된 판매 월");
  });
});
