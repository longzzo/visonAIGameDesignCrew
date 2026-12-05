export function unityPayload(response) {
  if (response?.isError) throw new Error("Unity 도구 실행 오류");
  let value = response?.structuredContent;
  if (!value) {
    const text = (response?.contents || response?.content || []).filter(item => item.type === "text" || typeof item.text === "string").map(item => item.text).join("\n");
    try { value = JSON.parse(text); } catch { throw new Error("Unity 결과 형식을 확인할 수 없습니다."); }
  }
  if (value.result && typeof value.result === "object" && "success" in value.result) value = value.result;
  if (value.success !== true) {
    const message = String(value.error || value.message || "Unity 작업 실패").slice(0, 1000);
    if (/No Unity Editor instances found/i.test(message)) throw new Error("연결된 Unity Editor가 없습니다. Unity Hub에서 대상 프로젝트를 열고 Editor의 MCP for Unity 연결을 시작하세요. Hub만 실행하면 연결되지 않습니다.");
    throw Object.assign(new Error(message), { unityRejected: value.success === false });
  }
  return value.data;
}

export function testCases(result) {
  return Array.isArray(result.results) ? result.results.filter(row => typeof row?.fullName === "string" && typeof row.state === "string")
    .map(row => ({ name: row.fullName, state: row.state })) : [];
}

export function matchesTestMode(response, requested) {
  return response?.mode == null || (typeof response.mode === "string" && response.mode.toLowerCase() === requested.toLowerCase());
}
