import { spawn } from "node:child_process";
import { findCodexExecutable, subscriptionEnvironment } from "./subscription-agents.mjs";

export function legacyCodexArguments({ workdir, readOnly, model, effort, images = [] }) {
  if (model && (typeof model !== "string" || model.length > 200 || /[\0\r\n]/.test(model))) throw new Error("Codex 모델 설정을 확인하세요.");
  if (effort && !["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"].includes(effort)) throw new Error("Codex 추론 설정을 확인하세요.");
  return ["exec", "--json", "--ephemeral", "--ignore-user-config", "--sandbox", readOnly ? "read-only" : "workspace-write", "--cd", workdir, "--skip-git-repo-check",
    "-c", 'model_provider="openai"', "-c", 'approval_policy="never"', "-c", "sandbox_workspace_write.network_access=false", "-c", 'web_search="disabled"', "-c", "mcp_servers={}",
    ...["apps", "plugins", "hooks", "multi_agent", "skill_mcp_dependency_install"].flatMap(name => ["--disable", name]),
    ...(model ? ["--model", model] : []), ...(effort ? ["-c", `model_reasoning_effort="${effort}"`] : []),
    ...(images.length ? [...images.flatMap(file => ["--image", file]), "--"] : []), "-"];
}

/** 종료 이벤트 전에 잠금을 풀지 않는다. SDK의 조기 generator 종료와 프로세스 종료를 분리한다. */
export async function runLegacyCodex({ workdir, readOnly = false, model = "", effort = "", images = [], prompt, signal, onEvent, onSpawn }) {
  signal?.throwIfAborted();
  const args = legacyCodexArguments({ workdir, readOnly, model, effort, images });
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 200_000) throw new Error("Codex 작업 입력이 비었거나 너무 큽니다.");
  return new Promise((resolve, reject) => {
    let buffer = "", stderr = "", length = 0, error = null, completed = false, final = "", usage = null;
    const child = spawn(findCodexExecutable(), args, { cwd: workdir, env: subscriptionEnvironment("codex"), windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] });
    const stop = reason => { error ||= new Error(reason); child.kill(); };
    const abort = () => stop("Codex 구독 작업이 중단되었습니다.");
    const timer = setTimeout(() => stop("Codex 단발 작업의 30분 한도에 도달했습니다."), 30 * 60_000);
    signal?.addEventListener("abort", abort, { once: true });
    const parse = line => {
      if (!line.trim() || error) return;
      try {
        const event = JSON.parse(line);
        if (event.type === "error" || event.type === "turn.failed") { stop("Codex가 실행 실패를 보고했습니다. 변경 파일을 확인하세요."); return; }
        if (event.type === "turn.completed") { completed = true; usage = event.usage || null; }
        if (event.type === "item.completed" && event.item?.type === "agent_message") final = String(event.item.text || final);
        try { onEvent?.(event); } catch { /* 화면 콜백 오류로 프로세스 수명을 끊지 않는다. */ }
      } catch { stop("Codex 이벤트 형식이 올바르지 않습니다."); }
    };
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      length += Buffer.byteLength(chunk);
      if (length > 8 * 1024 * 1024) return stop("Codex 출력이 8 MiB 한도를 넘었습니다.");
      buffer += chunk; let end;
      while ((end = buffer.indexOf("\n")) >= 0) { const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); parse(line); }
    });
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-2000); });
    child.stdin.on("error", () => {});
    child.on("error", value => { error ||= value; });
    child.on("close", code => {
      clearTimeout(timer); signal?.removeEventListener("abort", abort); parse(buffer);
      if (error || signal?.aborted) return reject(error || new Error("Codex 작업이 중단되었습니다."));
      if (code !== 0) return reject(new Error(`Codex 종료 오류 (${code}). ${stderr.replace(/\b(?:sk-|ghp_|nvapi-)[A-Za-z0-9_-]{12,}/g, "[REDACTED]")}`));
      if (!completed || !final.trim()) return reject(new Error("Codex가 완료된 응답을 반환하지 않았습니다."));
      resolve({ final, usage });
    });
    try { if (child.pid) onSpawn?.(child.pid); }
    catch { stop("Codex 자식 프로세스 기록에 실패했습니다."); return; }
    child.stdin.end(prompt);
    if (signal?.aborted) abort();
  });
}
