// 아티스트의 입력과 파일명을 Obsidian에서도 일반 텍스트로 표시한다.
export function literal(lines: string[]) {
  const body = lines.join("\n");
  const fence = "~".repeat(Math.max(3, ...Array.from(body.matchAll(/^ *~+/gm), match => match[0].trim().length + 1)));
  return [fence, body, fence].join("\n");
}
