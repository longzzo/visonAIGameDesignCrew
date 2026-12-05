import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareHandoffImage } from "../server/handoff-image.mjs";
import { attachHandoffImage, saveHandoff, readHandoff, updateHandoff, updateHandoffAnalysis, approveHandoff, reviewHandoff, handoffGoalSeed, handoffContext } from "../server/handoff-store.mjs";
import { previewHandoffAnalysis } from "../server/handoff-analysis.mjs";
import { buildGoalContext } from "../server/goal-context.mjs";
import { createProjectBackup, restoreProjectBackup } from "../server/backup-store.mjs";

describe("대화 관련 이미지·출처 보존", () => {
  let temp: string, record: any, png: string, jpeg: string;
  const project = "test";
  const consent = { storeOriginal: true, acknowledgePrivacy: true };
  const input = (base64 = png, line = 1) => ({ name: "테스트 참고.png", note: "이미지 메모 전용 비공개 문구", base64, source: { messageId: "message-1", line } });
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-handoff-image-")); vi.stubEnv("VE_DATA_ROOT", temp);
    const directory = path.join(temp, "workspace/projects/test"); fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "project.json"), JSON.stringify({ id: project, name: "첨부 테스트" }));
    record = saveHandoff(project, { title: "이미지 참고", format: "text", text: "목표: 테스트 UI 구현\n2번 자료\n3번 자료\n4번 자료\n5번 자료" }, { storeOriginal: true }).record;
    const canvas = createCanvas(16, 12); const context = canvas.getContext("2d"); context.fillStyle = "#ffd770"; context.fillRect(2, 2, 10, 6);
    png = canvas.toBuffer("image/png").toString("base64"); jpeg = canvas.toBuffer("image/jpeg").toString("base64");
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });
  it("PNG·JPEG 실제 규격을 검사하고 미리보기는 저장하지 않는다", async () => {
    for (const [data, mime] of [[png, "image/png"], [jpeg, "image/jpeg"]]) {
      const image = await prepareHandoffImage(input(data), record.source.messages);
      expect(image).toMatchObject({ width: 16, height: 12, mime, status: "unverified", base64: data });
    }
    expect(readHandoff(project, record.id)).toEqual(record);
  });
  it("명시적 로컬 보존·개인정보 확인 동의 없이는 저장하지 않는다", async () => {
    for (const value of [undefined, {}, { storeOriginal: true }, { acknowledgePrivacy: true }]) {
      await expect(attachHandoffImage(project, record.id, record.revision, input(), value)).rejects.toThrow(/동의/);
    }
    expect(readHandoff(project, record.id).attachments).toBeUndefined();
  });
  it("원본·원문 해시와 출처를 보존하고 이름 변경만으로 중복 저장하지 않는다", async () => {
    const added = await attachHandoffImage(project, record.id, record.revision, input(), consent);
    expect(added.record.source).toEqual(record.source); expect(added.record.items).toEqual(record.items);
    expect(added.record.attachments[0]).toMatchObject({ base64: png, source: { messageId: "message-1", line: 1 }, status: "unverified" });
    const again = await attachHandoffImage(project, record.id, added.record.revision, { ...input(), name: "renamed.jpg", note: "다른 메모" }, consent);
    expect(again.duplicate).toBe(true); expect(again.record).toEqual(added.record);
  });
  it("확장자로 위장한 SVG·잘못된 base64·잘린 이미지·해상도 폭탄을 거부한다", async () => {
    const huge = Buffer.from(png, "base64"); huge.writeUInt32BE(0xffffffff, 16);
    const cut = Buffer.from(png, "base64").subarray(0, 50);
    for (const data of ["abc=", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString("base64"), cut.toString("base64"), huge.toString("base64"), Buffer.alloc(1024 * 1024 + 1).toString("base64")]) {
      await expect(prepareHandoffImage(input(data), record.source.messages)).rejects.toThrow();
    }
    expect(readHandoff(project, record.id).attachments).toBeUndefined();
  });
  it("존재하지 않는 메시지·줄은 첨부 출처로 허용하지 않는다", async () => {
    for (const source of [{ messageId: "message-2", line: 1 }, { messageId: "message-1", line: 0 }, { messageId: "message-1", line: 100 }]) {
      await expect(prepareHandoffImage({ ...input(), source }, record.source.messages)).rejects.toThrow(/출처|메시지/);
    }
  });
  it("항목에 보존된 이미지 출처만 연결하고 목표 전환 시 이미지 바이너리·메모를 보내지 않는다", async () => {
    let current = (await attachHandoffImage(project, record.id, record.revision, input(), consent)).record;
    const image = current.attachments[0];
    expect(() => updateHandoff(project, current.id, current.revision, [{ ...current.items[0], source: { ...current.items[0].source, attachmentIds: ["image-unknown"] } }])).toThrow(/이미지 출처/);
    current = updateHandoff(project, current.id, current.revision, [{ ...current.items[0], source: { ...current.items[0].source, attachmentIds: [image.id] } }]);
    const preview = previewHandoffAnalysis(project, current.id, current.revision, { provider: "codex", ranges: [{ messageId: "message-1", startLine: 1, endLine: 1 }] });
    expect(preview.notice).toContain("첨부 이미지 1개"); expect(JSON.stringify(preview)).not.toContain(image.note); expect(JSON.stringify(preview)).not.toContain(png);
    current = approveHandoff(project, current.id, current.revision, { canonHash: reviewHandoff(project, current.id).canonHash, reviewedCanon: true, itemIds: [current.items[0].id] });
    const seed = handoffGoalSeed(project, current.id, current.revision);
    const context = handoffContext(project, seed.handoff);
    expect(context.items[0].source.attachmentIds).toEqual([image.id]); expect(context.items[0].evidence).toBe("unverified");
    const packed = buildGoalContext({ project, plan: { ...seed, scope: ["Assets/UI.cs"], testPlan: ["UI 검사"] }, attempts: [] });
    expect(packed.warnings.some(text => text.includes("이미지 원본"))).toBe(true);
    expect(packed.text).not.toContain(png); expect(packed.text).not.toContain(image.note); expect(packed.text).toContain(image.id);
  });
  it("낡은 버전·분석 진행 중·승인 기록에는 첨부하지 않는다", async () => {
    await expect(attachHandoffImage(project, record.id, 999, input(), consent)).rejects.toThrow(/변경/);
    let current = updateHandoffAnalysis(project, record.id, record.revision, () => ({ status: "running", jobId: "test" }));
    await expect(attachHandoffImage(project, current.id, current.revision, input(), consent)).rejects.toThrow(/미승인/);
    current = updateHandoffAnalysis(project, record.id, current.revision, () => ({ status: "canceled", jobId: "test" }));
    current = approveHandoff(project, current.id, current.revision, { canonHash: reviewHandoff(project, current.id).canonHash, reviewedCanon: true, itemIds: [current.items[0].id] });
    await expect(attachHandoffImage(project, current.id, current.revision, input(), consent)).rejects.toThrow(/미승인/);
  });
  it("첨부 수를 제한하고 실패 시 기존 네 이미지를 보존한다", async () => {
    let current = record;
    for (let line = 1; line <= 4; line++) current = (await attachHandoffImage(project, current.id, current.revision, input(png, line), consent)).record;
    await expect(attachHandoffImage(project, current.id, current.revision, input(png, 5), consent)).rejects.toThrow(/최대 4개/);
    expect(readHandoff(project, current.id)).toEqual(current);
  });
  it("디스크의 이미지 내용·해시·규격 변조를 감지한다", async () => {
    const current = (await attachHandoffImage(project, record.id, record.revision, input(), consent)).record;
    const file = path.join(temp, "workspace/projects/test/handoffs", `${record.id}.json`);
    for (const patch of [{ sha256: "0".repeat(64) }, { width: 32 }, { base64: jpeg }, { status: "verified" }]) {
      const altered = structuredClone(current); Object.assign(altered.attachments[0], patch); fs.writeFileSync(file, JSON.stringify(altered));
      expect(() => readHandoff(project, record.id)).toThrow(/무결성/);
    }
  });
  it("백업 복원은 원본 이미지와 출처를 보존하고 승인은 해제한다", async () => {
    let current = (await attachHandoffImage(project, record.id, record.revision, input(), consent)).record;
    current = updateHandoff(project, current.id, current.revision, [{ ...current.items[0], source: { ...current.items[0].source, attachmentIds: [current.attachments[0].id] } }]);
    current = approveHandoff(project, current.id, current.revision, { canonHash: reviewHandoff(project, current.id).canonHash, reviewedCanon: true, itemIds: [current.items[0].id] });
    const backup = createProjectBackup({ root: temp });
    const restored = restoreProjectBackup(backup.buffer, { root: temp });
    const copy = readHandoff(restored.imported[0].id, current.id);
    expect(copy.attachments).toEqual(current.attachments); expect(copy.items).toEqual(current.items); expect(copy.status).toBe("draft"); expect(copy.approvedIds).toEqual([]);
  });
});
