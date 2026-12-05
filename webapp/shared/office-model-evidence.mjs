export function missingOfficeEvidence(record) {
  if (!record) return ["기념비 검사 기록"];
  const missing = [];
  if (record.fileMatches !== true) missing.push("출처 기록과 GLB 파일 일치 확인");
  if (typeof record.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(record.sha256)) missing.push("GLB 파일 SHA-256");
  for (const [key, label] of [["provider", "제작 서비스"], ["taskId", "생성 작업 ID"], ["rightsEvidence", "해당 작업의 상업 사용권 근거"]]) {
    if (typeof record[key] !== "string" || !record[key].trim()) missing.push(label);
  }
  if (!missing.length && record.commercialUseConfirmed !== true) missing.push("상업 배포 권리 확인");
  return missing;
}

export function hasOfficeRightsRecord(record) {
  return missingOfficeEvidence(record).length === 0;
}

export function inspectOfficeModel(source, sha256) {
  const fileMatches = source?.file === "memorial.glb" && source.sha256 === sha256;
  const record = { fileMatches, sha256, provider: source?.provider, taskId: source?.taskId,
    rightsEvidence: typeof source?.rightsEvidence === "string" ? source.rightsEvidence.trim() : "",
    commercialUseConfirmed: source?.commercialUse === "confirmed" };
  return { ...record, commercialUseConfirmed: hasOfficeRightsRecord(record) };
}
