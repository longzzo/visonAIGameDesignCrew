export function parseDataCsv(text: string): string[][] {
  return scanDataCsv(text);
}

function scanDataCsv(text: string, onCell?: (row: number, col: number, start: number, end: number) => void): string[][] {
  const input = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  const offset = text.length - input.length;
  let start = 0;
  let row: string[] = [], cell = "", inQuotes = false, quoteClosed = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"' && input[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') { inQuotes = false; quoteClosed = true; }
      else cell += ch;
      continue;
    }
    if (ch === "," || ch === "\r" || ch === "\n") {
      onCell?.(rows.length, row.length, start + offset, i + offset);
      row.push(cell);
      cell = "";
      quoteClosed = false;
      if (ch !== ",") {
        if (ch === "\r" && input[i + 1] === "\n") i++;
        rows.push(row);
        row = [];
      }
      start = i + 1;
    } else if (ch === '"' && !cell && !quoteClosed) inQuotes = true;
    else if (ch === '"' || quoteClosed) throw new Error("CSV 따옴표를 확인하세요.");
    else cell += ch;
  }
  if (inQuotes) throw new Error("CSV 따옴표가 닫히지 않았습니다.");
  if (row.length || cell || quoteClosed) {
    onCell?.(rows.length, row.length, start + offset, text.length);
    rows.push([...row, cell]);
  }
  return rows;
}

export function replaceDataCsvCell(text: string, rowIndex: number, colIndex: number, value: string): string {
  let lastCol = -1, lastEnd = 0;
  const updated = replaceDataCsvCells(text, (row, col, end) => {
    if (row !== rowIndex) return undefined;
    lastCol = col;
    lastEnd = end;
    return col === colIndex ? value : undefined;
  });
  if (lastCol < 0 || colIndex <= lastCol) return updated;
  return text.slice(0, lastEnd) + ",".repeat(colIndex - lastCol) + encodeCell(value, false) + text.slice(lastEnd);
}

function encodeCell(value: string, preserveQuotes: boolean): string {
  return preserveQuotes || !value || /[",\r\n]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value;
}

export function replaceDataCsvCells(text: string, replacement: (row: number, col: number, end: number) => string | undefined): string {
  const parts: string[] = [];
  let cursor = 0;
  scanDataCsv(text, (row, col, start, end) => {
    const value = replacement(row, col, end);
    if (value === undefined) return;
    const cell = encodeCell(value, text[start] === '"');
    parts.push(text.slice(cursor, start), cell);
    cursor = end;
  });
  return parts.length ? parts.join("") + text.slice(cursor) : text;
}
