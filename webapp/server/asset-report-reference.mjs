// 이전 보고서는 본문을 보존하면서 저장 당시 대장 개정을 찾는다.
export function legacyAssetReview(report, project, sourceProject) {
  if (report?.agent !== "art" || typeof report.markdown !== "string" || !report.markdown.startsWith("# 에셋 수정 이력\n\n")) return null;
  const header = report.markdown.match(/^프로젝트 ([^\s]+) · 에셋 (asset-[\da-f-]+) · 대장 개정 (\d+)\n현재 승인본 · [^\n]*\n~{3,}\n\n## 원본과 리터치 버전/m);
  if (!header || (header[1] !== project && header[1] !== sourceProject)) return null;
  const revision = Number(header[3]);
  return Number.isSafeInteger(revision) && revision > 0 ? { id: header[2], revision } : null;
}
