/** 공통 앞뒤 줄을 제외한 변경 범위의 시작과 발췌를 제공한다. */
export function designDifference(previous: string, current: string) {
  const lines = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const a = lines(previous), b = lines(current);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const excerpt = (items: string[], end: number) => {
    if (start === end) return "해당 줄 없음";
    const text = items.slice(start, Math.min(end, start + 8)).join("\n");
    return (text.slice(0, 1200) || "(빈 줄)") + (end - start > 8 || text.length > 1200 ? "\n…" : "");
  };
  return endA === start && endB === start ? null : { line: start + 1, before: excerpt(a, endA), after: excerpt(b, endB) };
}
