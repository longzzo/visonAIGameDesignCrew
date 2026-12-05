type Entry = { path: string; applied: boolean; backup: string | null };
type Journal = { version: 1; status: "prepared" | "applied" | "interrupted"; error?: string; changes: Entry[]; unchangedPaths?: string[] };

function readJournal(content: string): Journal | null {
  try {
    const value = JSON.parse(content);
    if (value?.version !== 1 || !["prepared", "applied", "interrupted"].includes(value.status)
      || !Array.isArray(value.changes) || !value.changes.every((entry: Entry) =>
        typeof entry?.path === "string" && typeof entry.applied === "boolean" && (entry.backup === null || typeof entry.backup === "string"))
      || (value.error !== undefined && typeof value.error !== "string")
      || (value.unchangedPaths !== undefined && !(Array.isArray(value.unchangedPaths) && value.unchangedPaths.every((p: unknown) => typeof p === "string")))) return null;
    return value;
  } catch { return null; }
}

export function GoalChangeJournal({ content }: { content: string }) {
  const journal = readJournal(content);
  if (!journal) return <p>이 형식은 요약할 수 없습니다. 아래 JSON 원본을 확인하세요.</p>;
  const status = { prepared: "적용 준비", applied: "파일 적용 완료", interrupted: "파일 적용 중단" }[journal.status];
  return <section aria-label="파일 적용 내역" className="space-y-2">
    <h4>{status}</h4>
    {journal.error && <p className="break-words">중단 사유 · {journal.error}</p>}
    <p>당시 쓰기 완료 {journal.changes.filter(entry => entry.applied).length} / 변경 대상 {journal.changes.length}개</p>
    {journal.changes.length > 0 && <ul className="space-y-1">{journal.changes.map((entry, index) =>
      <li key={index} className="break-all"><code>{entry.path}</code> · {entry.applied ? "쓰기 완료 기록 있음" : "쓰기 완료 기록 없음"}
        {entry.backup && <> · 변경 전 백업 <code>{entry.backup}</code></>}
      </li>)}</ul>}
    {!!journal.unchangedPaths?.length && <details><summary>내용이 같아 건너뛴 파일 {journal.unchangedPaths.length}개</summary>
      <ul>{journal.unchangedPaths.map((p, i) => <li key={i} className="break-all"><code>{p}</code></li>)}</ul></details>}
  </section>;
}
