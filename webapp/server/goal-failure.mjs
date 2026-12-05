// 목표 실행의 중단 이유만 분류한다. 대체 제공자 선택이나 자동 재전송 권한은 부여하지 않는다.
const labels = { usage_limit: "구독 사용량 한도", rate_limit: "일시 호출 제한", authentication: "구독 로그인 확인 필요",
  model_unavailable: "선택 모델 사용 불가", temporary: "연결·서비스 오류", timeout: "응답 시간 초과",
  output_limit: "응답 크기 한도", invalid_response: "완료 응답 확인 실패", aborted: "실행 중단", execution: "실행 오류" };
export const scrubGoalFailure = value => String(value || "").replace(/\x1b\[[0-9;]*m/g, "")
  .replace(/\b(?:sk-|ghp_|github_pat_|nvapi-)[A-Za-z0-9_-]{12,}/g, "[REDACTED]")
  .replace(/\bBearer\s+[^\s"']+/gi, "Bearer [REDACTED]")
  .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization)\s*[:=]\s*)[^\s,;"']+/gi, "$1[REDACTED]").slice(-1500);

export function goalFailureCode(value) {
  const text = String(value || "");
  // 구독 소진과 짧은 429 제한을 구분한다. 잔량/해제 시각을 추측하지 않는다.
  if (/usage[ _-]?limit|quota|insufficient[_ ](?:quota|credits)|credit.?balance|사용량.*한도|구독.*한도/i.test(text)) return "usage_limit";
  if (/unauthorized|forbidden|authentication|invalid[_ ]api[_ ]key|(?:401|403)\b|login|로그인|token.*(?:expired|invalid)/i.test(text)) return "authentication";
  if (/rate[ _-]?limit|too many requests|\b429\b/i.test(text)) return "rate_limit";
  if (/model.*(?:not found|unsupported|unavailable|invalid)|model_not_found|지원하지 않는 모델/i.test(text)) return "model_unavailable";
  if (/overload|temporar|timeout|timed out|connection|network|ECONN|\b50[234]\b/i.test(text)) return "temporary";
  return "execution";
}

export function goalAiFailure(detail, { provider, code, sent = false, outcome } = {}) {
  const selected = Object.hasOwn(labels, code) ? code : goalFailureCode(detail);
  const safe = scrubGoalFailure(detail);
  const error = new Error(`${labels[selected]}: ${safe || "상세 정보 없음"}`);
  error.goalFailure = { code: selected, label: labels[selected], provider: ["claude", "codex"].includes(provider) ? provider : null,
    outcome: outcome || (!sent ? "not_sent" : ["usage_limit", "rate_limit", "authentication", "model_unavailable"].includes(selected) ? "failed" : "unknown"),
    automaticRetry: false };
  return error;
}

export function goalStopInfo(error, { stage, requested } = {}) {
  const supplied = error?.goalFailure;
  const code = requested === "time_limit" ? "timeout" : requested ? "aborted" : supplied?.code;
  if (!Object.hasOwn(labels, code)) return null;
  const outcome = ["not_sent", "failed", "unknown"].includes(supplied?.outcome) ? supplied.outcome : "unknown";
  const nextAction = outcome === "unknown"
    ? "이전 호출의 완료 결과를 확인하지 못했습니다. 저장한 파일·검토 기록과 제공자 사용량을 확인하세요. 다시 요청하면 구독 사용량이 추가될 수 있으며 구현부터 새 시도를 시작합니다."
    : code === "authentication" ? "사용자가 해당 공식 CLI에 다시 로그인한 뒤 상태를 확인하고 이어하기를 선택하세요."
    : code === "usage_limit" ? "구독 제공자에서 한도·해제 시점을 확인하세요. 대체 모델은 자동 선택하지 않았습니다."
    : code === "rate_limit" ? "제공자의 재시도 안내를 확인한 뒤 이어하기를 선택하세요. 정확한 해제 시각은 확인되지 않았습니다."
    : code === "model_unavailable" ? "선택한 계정에서 사용 가능한 모델인지 확인하세요. 실행 담당을 자동 교체하지 않았습니다."
    : "중단 이유와 저장된 결과를 확인하고 이어하기를 선택하세요. 자동 재전송하지 않았습니다.";
  return { code, label: labels[code], provider: supplied?.provider || null, stage: supplied?.stage || stage || "unknown", outcome, nextAction, automaticRetry: false, at: Date.now() };
}

/** 성공 메시지·소스 텍스트를 오류로 오인하지 않도록 실패 이벤트의 제한된 필드만 읽는다. */
export function codexFailureDetail(stdout) {
  for (const line of String(stdout).split(/\r?\n/)) {
    let event; try { event = JSON.parse(line); } catch { continue; }
    if (!["error", "turn.failed"].includes(event?.type)) continue;
    const fields = [event.code, event.message, event.error?.code, event.error?.message, typeof event.error === "string" ? event.error : null];
    const detail = fields.filter(value => typeof value === "string").join(" ");
    if (detail.trim()) return detail.slice(0, 6000);
  }
  return "";
}

export function claudeFailureDetail(stdout) {
  try {
    const response = JSON.parse(stdout);
    return response.is_error || response.subtype !== "success"
      ? (typeof response.result === "string" ? response.result.slice(0, 6000) : "") : "";
  } catch { return ""; }
}
