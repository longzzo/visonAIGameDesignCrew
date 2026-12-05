import { describe, expect, it, vi } from "vitest";
import { consumeSSE, completionLabel } from "../src/lib/devtask";

const done = { kind: "done", ok: true, final: "AI 응답" };
function stream(chunks: string[]) {
  return new Response(new ReadableStream({ start(controller) {
    for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
    controller.close();
  } }), { headers: { "content-type": "text/event-stream" } });
}
describe("개발 스트림의 실제 종료 확인", () => {
  it("청크 경계의 CRLF와 마지막 줄바꿈 없는 종료 결과를 읽는다", async () => {
    const callback = vi.fn();
    await consumeSSE(stream([': keepalive\r\n\r\ndata: {"kind":"say","text":"검토"}\r', '\n\r\n', `data: ${JSON.stringify(done)}`]), callback);
    expect(callback.mock.calls.map(([step]) => step.kind)).toEqual(["say", "done"]);
  });
  it.each([
    'data: {"kind":"say","text":"진행 중"}\n\n',
    'data: {invalid}\n\n',
    'data: {"kind":"done","final":"완료"}\n\n',
    `data: ${JSON.stringify(done)}\n\ndata: {"kind":"error","text":"뒤늦은 실패"}\n\n`,
  ])("끊김·잘못된 이벤트·종료 후 오류에 완료 알림을 보내지 않는다", async raw => {
    const callback = vi.fn();
    await expect(consumeSSE(stream([raw]), callback)).rejects.toThrow();
    expect(callback.mock.calls.some(([step]) => step.kind === "done")).toBe(false);
  });
  it("HTTP 실패와 JSON 오류 응답을 성공으로 처리하지 않는다", async () => {
    await expect(consumeSSE(new Response("denied", { status: 403 }), vi.fn())).rejects.toThrow("HTTP 403");
    await expect(consumeSSE(new Response("{}"), vi.fn())).rejects.toThrow("응답 형식");
  });
  it("콜백 오류를 파싱 실패로 숨기지 않는다", async () => {
    await expect(consumeSSE(stream(['data: {"kind":"say","text":"응답"}\n\n']), () => { throw new Error("UI 오류"); })).rejects.toThrow("UI 오류");
  });
  it("연결 중 오류가 나면 완료 이벤트를 보류한다", async () => {
    let sent = false;
    const callback = vi.fn();
    const response = new Response(new ReadableStream({ pull(controller) {
      if (!sent) { sent = true; controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(done)}\n\n`)); }
      else controller.error(new Error("연결 끊김"));
    } }), { headers: { "content-type": "text/event-stream" } });
    await expect(consumeSSE(response, callback)).rejects.toThrow("연결 끊김");
    expect(callback).not.toHaveBeenCalled();
  });
  it("레거시 성공 응답에도 검증 확인을 요구한다", () => {
    expect(completionLabel({ kind: "done", ok: true })).toContain("검증 확인 필요");
    expect(completionLabel({ kind: "done", ok: false })).not.toContain("제안만");
  });
});
