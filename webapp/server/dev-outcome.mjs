// AI 응답 종료는 구현·테스트 통과 증거가 아니다.
export function responseComplete(result) {
  return result?.ok === true && !result.empty
    && typeof result.final === "string" && !!result.final.trim()
    && !/^\(응답 없음|^\(작업 완료\)$/.test(result.final.trim())
    && (!result.finishReason || result.finishReason === "stop");
}

export function readReviewClaim(text) {
  // 본문 속 예시·인용·'통과하지 않음'을 최종 판정으로 추측하지 않는다.
  const lines = String(text ?? "").split(/\r?\n/).map(line => line.replace(/\*\*/g, "").trim());
  const claims = lines.filter(line => /^(?:최종\s*)?판정\s*[:：]/.test(line));
  if (claims.length !== 1) return "missing";
  const value = claims[0].replace(/^(?:최종\s*)?판정\s*[:：]\s*/, "");
  if (/^(?:❌\s*)?미흡(?:\s*[-—(:：]|$)/.test(value)) return "negative";
  if (/^(?:⚠️?\s*)?조건부(?:\s*[-—(:：]|$)/.test(value)) return "conditional";
  if (/^(?:✅\s*)?통과(?:\s*[-—(:：]|$)/.test(value)) return "positive";
  return "missing";
}

export function devCompletion(result, engine) {
  const textProvider = result?.engine === "ollama-local-direct" ? "로컬 Ollama"
    : result?.engine === "nvidia-api-direct" ? "NVIDIA 평가 API"
    : result?.textOnly === true ? "역할별 텍스트 모델" : null;
  return {
    kind: "done",
    ...(result?.lineCheck && { lineCheck: result.lineCheck }),
    ok: responseComplete(result),
    responseStatus: responseComplete(result) ? "complete" : "incomplete",
    implementation: textProvider || engine === "claude" || result?.degraded ? "read_only" : "unverified",
    ...(textProvider ? { textProvider } : {}),
    verification: "not_run",
    final: result?.final || "완료된 AI 응답이 없습니다.",
  };
}

export function meetingCompletion(stages, engine) {
  const required = [...("계획" in stages ? ["계획"] : []), "구현", "리뷰", "검토"];
  const incomplete = required.filter(name => !responseComplete(stages[name]));
  const claim = readReviewClaim(stages["검토"]?.final);
  const detail = incomplete.length ? `${incomplete.join("·")} 응답 미완료`
    : claim === "missing" ? "AI 검토 판정 누락"
    : claim === "negative" ? "AI 검토에서 미흡 보고"
    : claim === "conditional" ? "AI 검토에서 조건부 보고" : "AI 검토에서 통과 주장";
  return {
    ...devCompletion(stages["구현"], engine),
    // 회의의 ok는 최종 검증 결과다. 별도 실행기의 증거 없이는 통과시키지 않는다.
    ok: false,
    responseStatus: incomplete.length ? "incomplete" : "complete",
    reviewClaim: claim,
    incomplete,
    verdict: `⚠️ 검증 미완료 — ${detail} · 실제 테스트 증거 없음`,
    final: `개발 회의 종료 — ${detail}. 실제 테스트 증거가 없어 구현 완료·통과로 확정할 수 없습니다.`,
  };
}
