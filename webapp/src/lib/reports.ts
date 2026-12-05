// 프로젝트별 보고서(정식 명세서) 저장소 — /api/reports 입출력

/** 보고서 분류 — spec(명세서·규칙), minutes(회의록), report(그 외 일반 보고) */
export type ReportKind = "spec" | "minutes" | "report";

export interface ReportInfo {
  ts: number;
  agent: string;
  title: string;
  size: number;
  excerpt?: string;
  kind?: ReportKind;
  assetReview?: { id: string; revision: number; approvedCandidateId?: string };
  assetComparison?: { id: string; revision: number };
}

export interface ReportDoc extends Omit<ReportInfo, "size"> {
  markdown: string;
  assetComparison?: { id: string; revision: number; beforeId: string; afterId: string };
}

export function parseReportReference(text: string) {
  const match = /^프로젝트 (\S+) · 보고서 (\d+)$/.exec(text.trim());
  return match ? {project: match[1], number: match[2]} : null;
}

export function reportMatches(report: ReportInfo, query: string, agentName?: string, project?: string) {
  const reference = parseReportReference(query);
  if (reference) return reference.project === project && reference.number === String(report.ts);
  const normalized = query.normalize("NFC").trim();
  const number = /^(?:보고서\s+(\d+)|\[보고서\s+(\d+)\])$/.exec(normalized);
  if (number) return String(report.ts) === (number[1] ?? number[2]);
  if (normalized === String(report.ts)) return true;
  const ref = report.assetReview ?? report.assetComparison;
  const text = [report.title, report.agent, agentName, ref?.id].join(" ").normalize("NFC").toLowerCase();
  return normalized.toLowerCase().split(/\s+/).every(word => {
    if (!/^v\d+$/.test(word)) return text.includes(word);
    if (ref) return word === `v${ref.revision}`;
    return text.split(/[^\p{L}\p{N}]+/u).includes(word);
  });
}

/** kind 필드가 없는 옛 보고서는 제목으로 분류 — 노션 발행 측(notion-publish.mjs kindOf)과 규칙을 항상 동일하게 유지할 것 */
export function reportKind(r: { kind?: string; title: string }): ReportKind {
  if (r.kind === "spec" || r.kind === "minutes" || r.kind === "report") return r.kind;
  if (r.title.startsWith("회의록")) return "minutes";
  if (/명세서|규칙|스펙|사양/.test(r.title)) return "spec";
  return "report";
}

export async function listReports(project: string, body?: string, signal?: AbortSignal): Promise<ReportInfo[]> {
  const query = new URLSearchParams({project});
  if (body) query.set("body", body);
  const r = await fetch(`/api/reports?${query}`, {signal});
  if (!r.ok) throw new Error("보고서 목록 조회 실패");
  const data = await r.json();
  if (!Array.isArray(data.reports)) throw new Error("보고서 목록 응답 형식 오류");
  return data.reports;
}

export async function fetchReport(project: string, ts: number): Promise<ReportDoc> {
  const r = await fetch(`/api/reports?project=${encodeURIComponent(project)}&ts=${ts}`);
  if (!r.ok) throw new Error("보고서 조회 실패");
  return (await r.json()) as ReportDoc;
}

export async function saveReport(project: string, agent: string, title: string, markdown: string, kind?: ReportKind): Promise<number> {
  return (await saveReportWithReceipt(project, agent, title, markdown, kind)).ts;
}

export type ReportVaultReceipt = { status: "saved"; path: string } | { status: "failed" | "unavailable" | "unknown" };

export async function saveReportWithReceipt(project: string, agent: string, title: string, markdown: string, kind?: ReportKind, reference?: { id: string; revision: number } | ReportDoc["assetComparison"]): Promise<{ ts: number; vault: ReportVaultReceipt }> {
  const r = await fetch(`/api/reports?project=${encodeURIComponent(project)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agent, title, markdown, kind, ...(reference && "beforeId" in reference ? { assetComparison: reference } : { assetReview: reference }) }),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error(j.error || "보고서 저장 실패");
  return { ts: j.ts, vault: j.vault ?? { status: "unknown" } };
}

export async function deleteReport(project: string, ts: number): Promise<void> {
  const r = await fetch(`/api/reports?project=${encodeURIComponent(project)}&ts=${ts}`, { method: "DELETE" });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error(j.error || "보고서 삭제 실패");
}

/** 브라우저에서 .md 파일로 다운로드 */
export function downloadReport(doc: ReportDoc): void {
  const blob = new Blob([doc.markdown], { type: "text/markdown;charset=utf-8" });
  downloadBlob(blob, `${doc.title.replace(/[\\/:*?"<>|]/g, "_")}.md`);
}

export function downloadBlob(blob: Blob, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
