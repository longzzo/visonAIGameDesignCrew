import { describe, expect, it } from "vitest";
import { devCompletion, meetingCompletion, readReviewClaim, responseComplete } from "../server/dev-outcome.mjs";

describe("개발 완료와 검증 증거 구분", () => {
  it.each([undefined, {}, { ok: true, final: " " }, { ok: false, final: "완료" },
    { ok: true, final: "답변", empty: true }, { ok: true, final: "중간 응답", finishReason: "length" },
    { ok: true, final: "중간 응답", finishReason: "step_limit" }])("미완료 응답 거부: %j", value => {
    expect(responseComplete(value)).toBe(false);
  });
  it.each(["", "테스트 통과 예시", "판정: 통과하지 않음", "> 판정: 통과", "판정: 통과\n판정: 미흡"])("모호한 판정을 추측하지 않음: %s", text => {
    expect(readReviewClaim(text)).toBe("missing");
  });
  it("조건부 판정 뒤 설명의 미흡을 최종 판정으로 바꾸지 않는다", () => {
    expect(readReviewClaim("**판정**: ⚠️ 조건부 (기본 미흡)")).toBe("conditional");
  });
  it("모든 AI가 통과를 주장해도 실제 테스트 증거가 없으면 회의는 미검증이다", () => {
    const response = { ok: true, final: "판정: ✅ 통과" };
    const result = meetingCompletion({ 구현: response, 리뷰: response, 검토: response }, "codex");
    expect(result).toMatchObject({ ok: false, responseStatus: "complete", verification: "not_run", reviewClaim: "positive", implementation: "unverified" });
    expect(result.verdict).toContain("실제 테스트 증거 없음");
  });
  it("읽기 전용 응답과 대체 제안을 구현 증거로 승격하지 않는다", () => {
    expect(devCompletion({ ok: true, final: "코드 변경 완료" }, "claude")).toMatchObject({ implementation: "read_only", verification: "not_run" });
    expect(devCompletion({ ok: false, degraded: true, final: "제안" }, "subscription")).toMatchObject({ ok: false, implementation: "read_only" });
  });
});
