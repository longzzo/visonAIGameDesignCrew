type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);

export type ExportConversation =
  | { provider: "Claude"; name: string; messages: unknown[] }
  | { provider: "ChatGPT"; name: string; mapping: Fields; current: unknown };

export function exportConversations(input: unknown): ExportConversation[] {
  const entries = Array.isArray(input) ? input : [input];
  if (!entries.some(entry => object(entry) && ("mapping" in entry || (Array.isArray(input) && "chat_messages" in entry)))) return [];
  return entries.map(entry => {
    if (object(entry) && object(entry.mapping)) return { provider: "ChatGPT", name: String(entry.title ?? ""), mapping: entry.mapping, current: entry.current_node };
    if (object(entry) && Array.isArray(entry.chat_messages)) return { provider: "Claude", name: String(entry.name ?? ""), messages: entry.chat_messages };
    throw new Error("대화 목록의 형식을 확인하세요.");
  });
}

function chatMessageText(body: unknown) {
  if (!object(body) || !Array.isArray(body.parts) || !["text", "multimodal_text"].includes(String(body.content_type))) return null;
  const lines: string[] = [];
  let missingImages = 0;
  for (const part of body.parts) {
    if (typeof part === "string") lines.push(part);
    else if (body.content_type === "multimodal_text" && object(part) && part.content_type === "image_asset_pointer" && typeof part.asset_pointer === "string" && part.asset_pointer.trim()) {
      missingImages++;
      lines.push("[인계 시 이미지 생략 · 원본 파일 별도 첨부 필요]");
    } else return null;
  }
  return { text: lines.join("\n"), missingImages };
}

export function alternativeReplies(item: ExportConversation) {
  if (item.provider !== "ChatGPT") return [];
  const entries = Object.entries(item.mapping);
  const isConversationNode = (node: unknown) => object(node) && object(node.message)
    && object(node.message.author) && ["user", "assistant"].includes(String(node.message.author.role)) && visibleMessage(node.message);
  // 숨겨진 후속 노드가 있어도 마지막 사용자 지시나 답변을 선택할 수 있게 한다.
  const ancestors = new Set<string>();
  for (const [, node] of entries) {
    if (!object(node) || !isConversationNode(node)) continue;
    let parent = node.parent;
    while (typeof parent === "string" && !ancestors.has(parent)) {
      ancestors.add(parent);
      const previous = item.mapping[parent];
      parent = object(previous) ? previous.parent : undefined;
    }
  }
  let current = item.current;
  const seen = new Set<string>();
  while (typeof current === "string" && !seen.has(current)) {
    seen.add(current);
    const node = item.mapping[current];
    if (!object(node) || isConversationNode(node)) break;
    current = node.parent;
  }
  return entries.flatMap(([id, node]) => {
    if (id === current || ancestors.has(id) || !isConversationNode(node) || !object(node) || !object(node.message)) return [];
    const excerpt = chatMessageText(node.message.content)?.text.trim().replace(/\s+/g, " ").slice(0, 80);
    return excerpt ? [{ id, excerpt }] : [];
  });
}

function visibleMessage(message: Fields) {
  return !(object(message.metadata) && message.metadata.is_visually_hidden_from_conversation === true)
    && (message.recipient == null || message.recipient === "all") && (message.channel == null || message.channel === "final");
}

export function readExportConversation(item: ExportConversation, replyId?: string) {
  let missingImages = 0;
  if (item.provider === "Claude") return { text: JSON.stringify({ chat_messages: item.messages }), missingImages };
  const seen = new Set<string>();
  const messages: { role: string; content: string }[] = [];
  let cursor = replyId ?? item.current;
  do {
    if (typeof cursor !== "string" || seen.has(cursor) || !Object.prototype.hasOwnProperty.call(item.mapping, cursor))
      throw new Error("현재 답변까지 이어지는 대화 경로를 확인할 수 없습니다.");
    seen.add(cursor);
    const node = item.mapping[cursor];
    if (!object(node)) throw new Error("대화 노드를 읽을 수 없습니다.");
    cursor = node.parent;
    const message = node.message;
    if (message == null) continue;
    if (!object(message) || !object(message.author)) throw new Error("메시지 발화자를 확인하세요.");
    const role = message.author.role;
    if ((role !== "user" && role !== "assistant") || !visibleMessage(message)) continue;
    const body = chatMessageText(message.content);
    if (!body) throw new Error("선택한 경로에 지원하지 않는 본문이 있습니다. 필요한 대화를 텍스트로 분리하세요.");
    missingImages += body.missingImages;
    if (body.text.trim()) messages.push({ role, content: body.text });
  } while (cursor !== null);
  if (!messages.length) throw new Error("선택한 경로에 가져올 대화 텍스트가 없습니다.");
  return { text: JSON.stringify({ messages: messages.reverse() }), missingImages };
}

export function conversationSections(text: string) {
  const data = JSON.parse(text);
  const key = Array.isArray(data?.contents) ? "contents" : Array.isArray(data?.messages) ? "messages" : "chat_messages";
  const messages: unknown[] = Array.isArray(data) ? data : data?.[key];
  if (!Array.isArray(messages) || !messages.length) throw new Error("가져올 메시지 목록을 찾을 수 없습니다.");
  const encode = (items: unknown[]) => JSON.stringify(Array.isArray(data) ? items : { [key]: items });
  const encoder = new TextEncoder();
  const overhead = encoder.encode(encode([])).length;
  const sections: { first: number; last: number; text: string }[] = [];
  let start = 0, bytes = overhead;
  for (let i = 0; i < messages.length; i++) {
    const size = encoder.encode(JSON.stringify(messages[i])).length;
    if (size + overhead > 512 * 1024) throw new Error(`메시지 ${i + 1} 하나가 512 KiB를 넘습니다. 필요한 본문을 텍스트로 분리하세요.`);
    if (bytes + size + Number(i > start) > 512 * 1024 || i - start >= 2000) {
      sections.push({ first: start + 1, last: i, text: encode(messages.slice(start, i)) });
      start = i;
      bytes = overhead;
    }
    bytes += size + Number(i > start);
  }
  sections.push({ first: start + 1, last: messages.length, text: encode(messages.slice(start)) });
  return sections;
}

export function sectionMessageBodies(section: ReturnType<typeof conversationSections>[number]): string[] {
  const data = JSON.parse(section.text);
  const messages: unknown[] = Array.isArray(data) ? data : data.messages ?? data.contents ?? data.chat_messages;
  return messages.map(message => {
    if (!object(message)) return "";
    const blocks = data.contents ? message.parts : message.content;
    if (typeof blocks === "string") return blocks;
    if (Array.isArray(blocks) && blocks.length) return blocks.filter(object)
      .filter(block => typeof block.text === "string" && (data.contents ? Object.keys(block).length === 1 : block.type === "text"))
      .map(block => block.text).join("\n");
    return data.chat_messages && typeof message.text === "string" ? message.text : "";
  });
}

export function codexSessionConversation(jsonl: string) {
  let missingImages = 0;
  const messages: { role: string; content: string }[] = [];
  for (const [index, line] of jsonl.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); }
    catch { throw new Error(`Codex 세션 ${index + 1}행의 JSON을 읽을 수 없습니다.`); }
    if (!object(entry) || entry.type !== "event_msg" || !object(entry.payload)) continue;
    const event = entry.payload;
    if (event.type === "thread_rolled_back") throw new Error("되돌린 대화가 포함되어 있습니다. 이어갈 대화만 텍스트로 분리하세요.");
    if (event.type !== "user_message" && event.type !== "agent_message") continue;
    if (typeof event.message !== "string") throw new Error(`Codex 세션 ${index + 1}행의 대화 본문을 확인하세요.`);
    let content = event.message;
    if (event.type === "user_message") {
      const groups = [event.images, event.local_images];
      if (groups.some(group => group != null && !Array.isArray(group))) {
        throw new Error(`Codex 세션 ${index + 1}행의 이미지 첨부 목록을 확인하세요.`);
      }
      const count = groups.reduce<number>((sum, group) => sum + (Array.isArray(group) ? group.length : 0), 0);
      if (count) {
        missingImages += count;
        const marker = `[인계 시 이미지 ${count}개 생략 · 원본 파일 별도 첨부 필요]`;
        content = content.trim() ? content + "\n" + marker : marker;
      }
    }
    if (content.trim()) messages.push({ role: event.type === "user_message" ? "user" : "assistant", content });
  }
  if (!messages.length) throw new Error("Codex 세션에서 사용자·어시스턴트 대화 이벤트를 찾지 못했습니다.");
  return { text: JSON.stringify({ messages }), missingImages };
}
