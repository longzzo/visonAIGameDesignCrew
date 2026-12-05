import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { expect, it } from "vitest";
import { chatFilesApiPlugin, prepareChatFiles } from "../server/chat-files";
import { chatInputExcerpt, messageChatFiles, messageDocumentBudget } from "../shared/chat-files";
import { createCanvas } from "@napi-rs/canvas";

it("여러 문서의 발췌 표시를 실제 모델 입력과 맞추고 짧은 문서의 남는 분량을 활용한다", async () => {
  const projects = fs.mkdtempSync(path.join(os.tmpdir(), "ve-chat-files-"));
  fs.mkdirSync(path.join(projects, "test"));
  fs.writeFileSync(path.join(projects, "test/project.json"), "{}");
  const app = await createServer({ configFile: false, server: { middlewareMode: true }, plugins: [chatFilesApiPlugin(projects, () => true)] });
  const server = http.createServer(app.middlewares);
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("테스트 포트 확인 필요");
    const url = 'http://127.0.0.1:' + address.port + '/api/chat-files?project=test&agent=art';
    const upload = async (name: string, body: string) => {
      const response = await fetch(url + "&name=" + name, { method: "POST", body });
      expect(response.status).toBe(201);
      return (await response.json()).file;
    };
    const short = await upload("one.md", "A".repeat(100));
    const long = await upload("two.md", "B".repeat(8000));
    const other = await upload("three.md", "C".repeat(5949) + "🎮" + "D".repeat(2050));
    const prepare = (ids: string[]) => prepareChatFiles(projects, "test", "art", ids).context;
    expect(prepare([short.id, long.id])).toContain("B".repeat(8000));
    expect(messageChatFiles([short, long]).some(file => file.truncated)).toBe(false);
    const files = messageChatFiles([short, long, other]);
    expect(files.map(file => Boolean(file.truncated))).toEqual([false, true, true]);
    const context = prepare(files.map(file => file.id));
    expect(context.match(/일부만 포함/g)).toHaveLength(2);
    expect(context.match(/B+/)?.[0].length).toBe(5950);
    expect(context.match(/C+/)?.[0].length).toBe(5949);
    expect(context).not.toMatch(/[\uD800-\uDBFF]$/m);
    for (const file of files) {
      const excerpt = await (await fetch(url + "&id=" + file.id + "&excerpt=1")).json();
      const preview = chatInputExcerpt(excerpt.text, messageDocumentBudget(files, file.id)!);
      expect(context.split(file.name)[1].split("\n")[1]).toBe(preview);
    }
    expect(messageDocumentBudget([{ ...short, excerptLength: undefined }, long], long.id)).toBeUndefined();
    const png = createCanvas(8, 8).toBuffer("image/png");
    const imageResponse = await fetch(url + "&name=art.png", { method: "POST", body: new Uint8Array(png) });
    expect(imageResponse.status).toBe(201);
    const image = (await imageResponse.json()).file;
    const list = await (await fetch(url + "&list=1")).json();
    expect(list.incomplete).toBe(false);
    expect(list.files.map((file: { id: string }) => file.id)).toEqual([image.id, short.id, other.id, long.id]);
    expect(await (await fetch(url.replace("agent=art", "agent=pm") + "&list=1")).json()).toEqual({ files: [], incomplete: false });
    const mixed = prepareChatFiles(projects, "test", "art", [image.id, short.id, long.id, other.id]);
    expect(mixed.images).toHaveLength(1);
    expect(Buffer.from(mixed.images[0].data, "base64")).toEqual(png);
    expect(messageDocumentBudget([image, ...files], long.id)).toBe(5950);
    const original = await fetch(url + "&id=" + other.id);
    expect(await original.text()).toContain("🎮" + "D".repeat(2050));
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await app.close();
    fs.rmSync(projects, { recursive: true, force: true });
  }
});
