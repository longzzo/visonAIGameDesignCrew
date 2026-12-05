export const CHAT_FILE_COUNT = 4;
export const CHAT_FILE_BYTES = 4 * 1024 * 1024;
export const CHAT_IMAGE_BYTES = 6 * 1024 * 1024;
export const CHAT_TEXT_CHARS = 12_000;
export const CHAT_FILE_ACCEPT = ".png,.jpg,.jpeg,.pdf,.txt,.md,.csv,.json,.log";

export interface ChatFile {
  id: string;
  name: string;
  kind: "image" | "document";
  mime: string;
  bytes: number;
  width?: number;
  height?: number;
  truncated?: boolean;
  excerptLength?: number;
}

export interface ChatFileSelection {
  project: string;
  ids: string[];
  localOnly?: boolean;
}

export function chatFileEndpoint(project: string, agent: string, fields: Record<string, string> = {}) {
  return "/api/chat-files?" + new URLSearchParams({ project, agent, ...fields });
}

// 짧은 문서에 쓰지 않은 분량은 긴 문서들이 나누어 사용한다.
export function chatDocumentLimits(lengths: number[]) {
  const limits = Array<number>(lengths.length);
  const ordered = lengths.map((length, index) => ({ length, index })).sort((a, b) => a.length - b.length);
  let remaining = CHAT_TEXT_CHARS;
  ordered.forEach(({ length, index }, position) => {
    const limit = Math.min(length, Math.floor(remaining / (ordered.length - position)));
    limits[index] = limit;
    remaining -= limit;
  });
  return limits;
}

export function messageChatFiles(files: ChatFile[]): ChatFile[] {
  const docs = files.filter(file => file.kind === "document");
  const limits = chatDocumentLimits(docs.map(file => file.excerptLength ?? CHAT_TEXT_CHARS));
  const partial = new Set(docs.filter((file, index) => file.excerptLength !== undefined && file.excerptLength > limits[index]).map(file => file.id));
  return files.map(file => partial.has(file.id) ? { ...file, truncated: true } : file);
}

export function messageDocumentBudget(files: ChatFile[], id: string): number | undefined {
  const docs = files.filter(file => file.kind === "document");
  const index = docs.findIndex(doc => doc.id === id);
  if (index < 0) return undefined;
  if (docs.length === 1) return CHAT_TEXT_CHARS;
  if (docs.some(doc => doc.excerptLength === undefined)) return undefined;
  return chatDocumentLimits(docs.map(doc => doc.excerptLength!))[index];
}

export function chatInputExcerpt(text: string, budget: number) {
  return text.slice(0, budget).replace(/[\uD800-\uDBFF]$/, "");
}
