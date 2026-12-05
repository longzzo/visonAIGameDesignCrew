import type { GddChoice, GddConflict } from "../shared/gdd-edit.ts";

interface Section { key: string; title: string; lines: string[] }

function sections(text: string): Section[] | null {
  const intro = { key: "intro", title: "제목과 서문", lines: [] as string[] };
  const list = [intro];
  const keys = new Set<string>();
  let section = intro;
  let fence = "";
  let comment = false;
  for (const raw of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const line = raw.replace(/\r?\n$/, "");
    const code = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (code && code[1][0] === fence[0] && code[1].length >= fence.length && !code[2].trim()) fence = "";
    } else if (comment) {
      if (line.includes("-->")) comment = false;
    } else if (code && (code[1][0] !== "`" || !code[2].includes("`"))) {
      fence = code[1];
    } else {
      const start = line.indexOf("<!--");
      if (start >= 0 && !line.includes("-->", start)) comment = true;
      const heading = /^ {0,3}##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line)?.[1].trim();
      if (heading) {
        const key = "section:" + heading;
        if (keys.has(key)) return null;
        keys.add(key);
        section = { key, title: heading, lines: [] };
        list.push(section);
      }
    }
    section.lines.push(raw);
  }
  return list;
}

export function mergeGdd(base: string, saved: string, mine: string, choices: Record<string, GddChoice> = {}) {
  // Browser textareas use LF even when the file opened from disk uses CRLF.
  if (saved.includes("\r\n") && !/(?<!\r)\n/.test(saved)) mine = mine.replace(/\r?\n/g, "\r\n");
  const conflicts: GddConflict[] = [];
  const resolve = (key: string, title: string, prior: string, current: string, draft: string) => {
    if (draft === current || current === prior) return draft;
    if (draft === prior) return current;
    const selected = Object.prototype.hasOwnProperty.call(choices, key) ? choices[key] : undefined;
    if (selected === "mine") return draft;
    if (selected === "saved") return current;
    conflicts.push({ key, title, base: prior, saved: current, mine: draft });
    return current;
  };
  if (saved === base || mine === base || saved === mine) return { markdown: resolve("document", "문서 전체", base, saved, mine), conflicts };
  const baseSections = sections(base);
  const savedSections = sections(saved);
  const draftSections = sections(mine);
  const sameOrder = (other: Section[] | null) => other && baseSections?.length === other.length && other.every((value, index) => value.key === baseSections[index].key);
  if (!baseSections || !savedSections || !draftSections || !sameOrder(savedSections) || !sameOrder(draftSections)) {
    return { markdown: resolve("document", "문서 전체 · 절 구성 변경", base, saved, mine), conflicts };
  }
  const markdown = baseSections.map((section, index) => resolve(section.key, section.title, section.lines.join(""),
    savedSections[index].lines.join(""), draftSections[index].lines.join(""))).join("");
  return { markdown, conflicts };
}
