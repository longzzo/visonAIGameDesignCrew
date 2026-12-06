export type Gate = {
  id: string;
  requirement: string;
  status: string;
  references: string[];
};
export function parseLedger(markdown: string) {
  const gates: Gate[] = [];
  const seen = new Set<string>();
  for (const line of markdown.split(/\r?\n/)) {
    if (!/^\|\s*I\d+\s*\|/.test(line)) continue;
    const [, id, requirement, status, evidence] = line.split("|").map(cell => cell.trim());
    if (!/^I(0[1-9]|[12]\d|3[0-6])$/.test(id) || seen.has(id) || !requirement || !status)
      throw new Error("항목 번호·인수 조건·판정을 확인하세요.");
    seen.add(id);
    const links = Array.from((evidence || "").matchAll(/\]\((evidence\/[A-Za-z0-9._/-]+)\)/g), match => match[1]);
    gates.push({id, requirement, status, references: links.filter(link => link.split("/").every(part => part && part !== "." && part !== ".."))});
  }
  if (gates.length !== 36) throw new Error("I01부터 I36까지 모두 포함된 인수표를 선택하세요.");
  const version = markdown.match(/^([\d.]+) 기준/m)?.[1];
  return {version, gates};
}
export const passedGate = (gate: Gate) => ["기술 검증","실제 팀 앱 검증"].includes(gate.status);
