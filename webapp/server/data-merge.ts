import { parseDataCsv, replaceDataCsvCells } from "../shared/data-csv.ts";
import { isDeepStrictEqual } from "node:util";

const absent = Symbol("absent");
type Value = string | number | boolean | null | Value[] | { [key: string]: Value };
type EditValue = Value | typeof absent;
type Choices = Record<string, "mine" | "saved">;
const has = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key);
export interface DataConflict { key: string; path: string; base: string; saved: string; mine: string }

function display(value: EditValue): string {
  if (value === absent) return "(없음)";
  const text = JSON.stringify(value, null, 2);
  return text.length > 2000 ? text.slice(0, 1999) + "…" : text;
}

function object(value: EditValue): value is Record<string, Value> {
  return value !== absent && value !== null && typeof value === "object" && !Array.isArray(value);
}

function compare(base: EditValue, saved: EditValue, mine: EditValue, choices: Choices, conflicts: DataConflict[], path: string[] = []): EditValue {
  if (isDeepStrictEqual(mine, saved) || isDeepStrictEqual(saved, base)) return mine;
  if (isDeepStrictEqual(base, mine)) return saved;
  if (object(base) && object(saved) && object(mine)) {
    const entries = new Set([...Object.keys(base), ...Object.keys(saved), ...Object.keys(mine)]);
    const get = (record: Record<string, Value>, key: string) => has(record, key) ? record[key] : absent;
    const merged: [string, Value][] = [];
    for (const name of entries) {
      const value = compare(get(base, name), get(saved, name), get(mine, name), choices, conflicts, [...path, name]);
      if (value !== absent) merged.push([name, value]);
    }
    return Object.fromEntries(merged);
  }

  if (Array.isArray(base) && Array.isArray(saved) && Array.isArray(mine)) {
    const records = [rowsById(base), rowsById(saved), rowsById(mine)];
    const [b, s, m] = records;
    if (b && s && m && currentOrder(b, s) && currentOrder(b, m)) {
      const merged = compare(b, s, m, choices, conflicts, path);
      if (object(merged)) return Object.values(merged);
    }
  }

  const key = JSON.stringify(path);
  if (has(choices, key)) {
    if (choices[key] === "mine") return mine;
    if (choices[key] === "saved") return saved;
  }
  conflicts.push({ key, path: path.join(" / ") || "파일 전체", base: display(base), saved: display(saved), mine: display(mine) });
  return saved;
}

function rowsById(rows: Value[]): Record<string, Value> | null {
  const result: [string, Value][] = [];
  const used = new Set<string>();
  for (const row of rows) {
    if (!object(row) || !has(row, "id") || (typeof row.id !== "string" && typeof row.id !== "number") || row.id === "") return null;
    const id = typeof row.id === "string" ? "행 " + row.id : "숫자 ID " + row.id;
    if (used.has(id)) return null;
    used.add(id);
    result.push([id, row]);
  }
  return Object.fromEntries(result);
}

function currentOrder(base: Record<string, Value>, next: Record<string, Value>): boolean {
  const surviving = Object.keys(base).filter(key => has(next, key));
  // New records can be appended without moving the existing sequence.
  const ordered = Object.keys(next);
  return surviving.every((key, index) => ordered[index] === key);
}

function keyedCsv(rows: string[][]): Value[] | null {
  const [header, ...body] = rows;
  if (!header || !header.includes("id") || new Set(header).size !== header.length || header.some(name => name === "")) return null;
  if (body.some(row => row.length !== header.length || !row[header.indexOf("id")])) return null;
  const records = body.map(row => Object.fromEntries(header.map((column, index) => [column, row[index]])));
  return rowsById(records) ? records : null;
}

function printCsv(header: string[], rows: Value[], newline: string): string {
  const quote = (cell: string) => /[",\n\r]/.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell;
  const lines = [header, ...rows.map(row => header.map(column => String((row as Record<string, Value>)[column])))];
  return lines.map(line => line.map(quote).join(",")).join(newline) + newline;
}

export function verifyDataContent(file: string, content: string) {
  if (/\.json$/i.test(file)) JSON.parse(content.replace(/^\uFEFF/, ""));
  else parseDataCsv(content);
}

export function mergeDataFile(file: string, base: string | null, saved: string | null, mine: string, choices: Choices = {}) {
  const conflicts: DataConflict[] = [];
  if (saved === base || saved === mine) return { content: mine, conflicts };
  if (base === mine) return { content: saved, conflicts };
  if (base !== null && saved !== null) {
    if (/\.json$/i.test(file)) {
      try {
        const [b, s, m] = [base, saved, mine].map(value => JSON.parse(value.replace(/^\uFEFF/, "")) as Value);
        const merged = compare(b, s, m, choices, conflicts);
        return { content: JSON.stringify(merged, null, 2) + "\n", conflicts };
      } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    } else {
      try {
        const [baseRows, savedRows, mineRows] = [base, saved, mine].map(parseDataCsv);
        if (isDeepStrictEqual(baseRows[0], savedRows[0]) && isDeepStrictEqual(baseRows[0], mineRows[0])) {
          const [b, s, m] = [baseRows, savedRows, mineRows].map(keyedCsv);
          if (b && s && m) {
            const merged = compare(b, s, m, choices, conflicts) as Value[];
            const header = savedRows[0];
            const idColumn = header.indexOf("id");
            const sameRows = merged.length === savedRows.length - 1 && merged.every((row, i) =>
              object(row) && row.id === savedRows[i + 1][idColumn]);
            if (sameRows) {
              const content = replaceDataCsvCells(saved, (row, col) => {
                if (row === 0) return undefined;
                const value = String((merged[row - 1] as Record<string, Value>)[header[col]]);
                return value === savedRows[row][col] ? undefined : value;
              });
              return { content, conflicts };
            }
            const newline = saved.includes("\r\n") ? "\r\n" : "\n";
            return { content: (saved.startsWith("\uFEFF") ? "\uFEFF" : "") + printCsv(savedRows[0], merged, newline), conflicts };
          }
        }
      } catch { /* 손상되거나 구조가 달라진 표는 파일 단위로 대조한다. */ }
    }
  }

  const choice = choices["[]"];
  if (choice === "mine") return { content: mine, conflicts };
  if (choice === "saved") return { content: saved, conflicts };
  conflicts.push({ key: "[]", path: "파일 전체", base: display(base ?? absent), saved: display(saved ?? absent), mine: display(mine) });
  return { content: saved, conflicts };
}
