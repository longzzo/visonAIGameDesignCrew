import type { ReportVaultReceipt } from "../lib/reports";
import { useVE } from "../store";

export async function openArtReport(project: string, ts: number) {
  if (useVE.getState().activeProject !== project) return;
  await useVE.getState().openReport(ts, true);
  const state = useVE.getState();
  if (state.activeProject === project && state.docViewer === "reports" && state.reportPreview?.ts === ts) state.setArtStudioOpen(false);
}

export function ArtReportReceipt({ project, receipt, label, busy, run }: {
  project: string; receipt: { ts: number; vault: ReportVaultReceipt }; label: string;
  busy: boolean; run: (operation: () => Promise<void>) => Promise<void>;
}) {
  return <>
    <p role="status">프로젝트 보고서함에 저장했습니다. {receipt.vault.status === "saved"
      ? `옵시디안 볼트 안의 파일 · ${receipt.vault.path}`
      : receipt.vault.status === "unavailable" ? "옵시디안 볼트 미연결"
      : receipt.vault.status === "failed" ? "옵시디안 사본 저장 실패" : "옵시디안 저장 결과 미확인"}</p>
    <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => {
      await openArtReport(project, receipt.ts);
    })}>보고서함에서 {label} 열기</button>
  </>;
}
