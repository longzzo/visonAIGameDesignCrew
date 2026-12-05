// 개발 작업 — Codex SDK 또는 OpenAI 호환 제공자 SSE 스트림 소비

export interface DevStep {
  kind: "task" | "say" | "tool" | "toolResult" | "done" | "error" | "phase";
  text?: string;
  server?: string;
  name?: string;
  args?: unknown;
  isError?: boolean;
  ok?: boolean;
  final?: string;
  agent?: string;
  responseStatus?: "complete" | "incomplete";
  lineCheck?: {expected:number; actual:number};
  implementation?: "read_only" | "unverified";
  textProvider?: string;
  verification?: "not_run";
}

export function completionLabel(step: DevStep): string {
  if (step.lineCheck && step.lineCheck.expected !== step.lineCheck.actual)
    return `⚠️ 요약 형식 확인 필요 · 요청 ${step.lineCheck.expected}줄 / 응답 ${step.lineCheck.actual}줄`;
  if (step.responseStatus === "incomplete") return "⚠️ AI 응답 미완료 · 검증 미완료";
  if (step.textProvider) return `${step.textProvider} · 텍스트 작업 완료`;
  if (step.implementation === "read_only") return "📖 읽기 전용 응답 · 구현·검증 미완료";
  if (step.ok === false) return "⚠️ 검증 미완료";
  return "💬 AI 응답 종료 · 구현·검증 확인 필요";
}

export async function consumeSSE(res: Response, onStep: (s: DevStep) => void): Promise<void> {
  if (!res.ok) throw new Error(`개발 요청 실패 (HTTP ${res.status})`);
  if (!res.headers.get("content-type")?.includes("text/event-stream")) throw new Error("개발 응답 형식이 올바르지 않습니다.");
  if (!res.body) throw new Error("스트림 없음");
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let terminal: DevStep | undefined;
  const accept = (block: string) => {
    const data = block.split(/\r?\n/).filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).replace(/^ /, "")).join("\n");
    if (!data) return;
    let step: DevStep;
    try { step = JSON.parse(data); } catch { throw new Error("개발 스트림을 읽지 못했습니다. 완료 여부를 확인하세요."); }
    if (!step || !["task", "say", "tool", "toolResult", "done", "error", "phase"].includes(step.kind)) {
      throw new Error("알 수 없는 개발 스트림 이벤트입니다.");
    }
    if (terminal) throw new Error("종료 이후 추가 개발 이벤트가 도착했습니다.");
    if (step.kind === "error") throw new Error(step.text || "개발 작업 실행 실패");
    if (step.kind === "done") {
      if (typeof step.ok !== "boolean" || typeof step.final !== "string" || !step.final.trim()) {
        throw new Error("개발 작업 종료 결과가 누락되었습니다.");
      }
      terminal = step;
    } else onStep(step);
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buf += done ? dec.decode() : dec.decode(value, { stream: true });
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buf))) {
        accept(buf.slice(0, boundary.index));
        buf = buf.slice(boundary.index + boundary[0].length);
      }
      if (buf.length > 1_000_000) throw new Error("개발 스트림 이벤트가 너무 큽니다.");
      if (done) break;
    }
    if (buf.trim()) accept(buf);
    if (!terminal) throw new Error("완료 결과 없이 연결이 종료되었습니다. 실제 변경 내용을 확인한 후 이어가세요.");
    // 스트림 전체가 정상 종료된 뒤에만 종료 알림을 전달한다.
    onStep(terminal);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** 개발 회의 — 리드 구현 → 코드 리뷰 → 테스트 검증을 순차 스트리밍 */
export type DevEngine = "subscription" | "claude" | "codex" | "provider";

export async function runDevMeeting(
  leadId: string,
  task: string,
  onStep: (s: DevStep) => void,
  engine: DevEngine = "subscription",
  publicEvaluation = false
): Promise<void> {
  const res = await fetch("/api/dev-meeting", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ leadId, task, engine, publicEvaluation }),
  });
  await consumeSSE(res, onStep);
}

/** 개발 에이전트에게 태스크를 주고 진행 단계를 콜백으로 스트리밍 */
export async function runDevTask(
  agentId: string,
  task: string,
  onStep: (s: DevStep) => void,
  model?: string,
  engine: DevEngine = "subscription",
  publicEvaluation = false
): Promise<void> {
  const res = await fetch("/api/dev-task", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agentId, task, model, engine, publicEvaluation }),
  });
  await consumeSSE(res, onStep);
}
