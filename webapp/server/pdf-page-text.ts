import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import type { TextContent } from "pdfjs-dist/types/src/display/api";

export async function loadPdfReader() {
  // Electron utilityProcess needs the same canvas globals and local worker as Node.
  for (const [name, value] of Object.entries({ DOMMatrix, ImageData, Path2D })) {
    if (!(name in globalThis)) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  }
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const worker = createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");
  pdf.GlobalWorkerOptions.workerSrc = pathToFileURL(worker).href;
  return pdf;
}

export function pdfPageText(content: TextContent) {
  const lines: string[] = [];
  let lastY: number | null = null;
  let line = "";
  for (const item of content.items) {
    if (!("str" in item)) continue;
    const y = Math.round(item.transform?.[5] ?? 0);
    if (lastY !== null && Math.abs(y - lastY) > 2) {
      if (line.trim()) lines.push(line.trimEnd());
      line = "";
    }
    line += item.str + (item.hasEOL ? "" : " ");
    lastY = y;
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines.join("\n");
}
