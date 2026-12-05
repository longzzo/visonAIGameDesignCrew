export async function digestLog(text: string) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 65536) throw new Error("실행 기록은 각각 64KB 이하여야 합니다.");
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function restoreCombat(text: string, buildGuid: string, zip: string) {
  const value = JSON.parse(text);
  if (value?.format !== "ve-combat-1") throw new Error("원본 포함 대조 파일을 선택하세요. 요약만 저장했다면 실행 기록 두 개를 다시 선택하세요.");
  if (value.buildGuid !== buildGuid || value.zip !== zip) throw new Error("빌드 GUID 또는 ZIP 해시가 현재 후보와 다릅니다.");
  async function decode(mode: "boss" | "vent") {
    const entry = value.files?.[mode];
    if (typeof entry?.text !== "string" || entry.sha !== await digestLog(entry.text))
      throw new Error("실행 기록이 없거나 저장한 해시와 다릅니다.");
    if (JSON.parse(entry.text.replace(/^\uFEFF/, ""))?.buildGuid !== buildGuid) throw new Error("다른 빌드의 실행 기록이 포함되어 있습니다.");
    return { text: entry.text as string, sha: entry.sha as string };
  }
  return { boss: await decode("boss"), vent: await decode("vent") };
}
