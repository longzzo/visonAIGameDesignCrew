import { describe, expect, it } from "vitest";
import { buildBudgetedContext, estimateContextTokens } from "../src/lib/context";

describe("context budget", () => {
  it("keeps high priority blocks and stays under budget", () => {
    const result = buildBudgetedContext(
      [
        { id: "style", label: "스타일", text: "스타일 ".repeat(900), priority: 10, maxTokens: 500 },
        { id: "decisions", label: "확정 결정", text: "결정 ".repeat(900), priority: 100, maxTokens: 500 },
        { id: "vault", label: "옵시디안", text: "기억 ".repeat(900), priority: 80, maxTokens: 500 },
      ],
      900
    );
    expect(result.usedTokens).toBeLessThanOrEqual(900);
    expect(result.text).toContain("[확정 결정]");
    expect(result.text.indexOf("[확정 결정]")).toBeLessThan(result.text.indexOf("[옵시디안]"));
    expect(result.savedTokens).toBeGreaterThan(0);
    expect(result.compressed).toContain("확정 결정");
  });

  it("marks blocks that do not fit instead of silently losing them", () => {
    const result = buildBudgetedContext(
      [
        { id: "a", label: "필수", text: "A".repeat(850), priority: 100, required: true },
        { id: "b", label: "낮은 우선순위", text: "B".repeat(1500), priority: 1, atomic: true },
      ],
      400
    );
    expect(result.text).toContain("A".repeat(850));
    expect(result.omitted).toContain("낮은 우선순위");
    expect(estimateContextTokens(result.text)).toBeLessThanOrEqual(400);
  });
  it("긴 첫 문서가 작은 예산을 독점하지 않고 서로 다른 두 출처를 남긴다", () => {
    const result = buildBudgetedContext([
      { id: "a", label: "설계.md", text: "첫 출처의 설계 조건입니다. ".repeat(390), priority: 100 },
      { id: "b", label: "기획.md", text: "둘째 출처의 기획 조건입니다. ".repeat(380), priority: 90 },
    ], 800);
    expect(result.text).toContain("[설계.md]");
    expect(result.text).toContain("둘째 출처의 기획 조건");
    expect(result.compressed).toEqual(["설계.md", "기획.md"]);
    expect(result.usedTokens).toBeLessThanOrEqual(800);
  });

  it("필수 항목을 자르지 않고 예산 초과 시 중지한다", () => {
    const block = { id: "a", label: "승인된 범위", text: "원문".repeat(600), priority: 10, required: true };
    const minimum = estimateContextTokens("[승인된 범위]\n" + block.text);
    expect(() => buildBudgetedContext([block], minimum - 1)).toThrow(`최소 약 ${minimum}토큰`);
    expect(buildBudgetedContext([block], minimum).usedTokens).toBe(minimum);
    expect(() => buildBudgetedContext([{ ...block, text: "가".repeat(20001) }], 8000)).toThrow("회의에 연결한 인계를 줄이세요");
  });

  it("같은 문서의 후속 항목보다 새 출처의 첫 항목을 먼저 보존한다", () => {
    const result = buildBudgetedContext([
      { id: "1", group: "a", label: "A 첫 항목", text: "A1 ".repeat(40), priority: 10, atomic: true },
      { id: "2", group: "a", label: "A 두 번째", text: "A2 ".repeat(260), priority: 10, atomic: true },
      { id: "3", group: "b", label: "B 첫 항목", text: "B1 ".repeat(40), priority: 8, atomic: true },
    ], 400);
    expect(result.text).toContain("B 첫 항목");
    expect(result.omitted).toContain("A 두 번째");
  });

  it("긴 원문 인용도 출처별로 한 건씩 온전히 남긴다", () => {
    const items = [
      { id: "a1", group: "a", label: "기획 메모 1", text: "수문 전투 ".repeat(66) + "출처 A:3", priority: 92, atomic: true },
      { id: "a2", group: "a", label: "기획 메모 2", text: "후속 설명 ".repeat(66) + "출처 A:4", priority: 92, atomic: true },
      { id: "b1", group: "b", label: "아트 검토", text: "예고 대비 ".repeat(66) + "출처 B:7", priority: 90, atomic: true },
    ];
    const result = buildBudgetedContext(items, 400);
    expect(result.text).toContain(items[0].text);
    expect(result.text).toContain(items[2].text);
    expect(result.omitted).toEqual(["기획 메모 2"]);
    expect(result.compressed).toEqual([]);
    expect(result.usedTokens).toBeLessThanOrEqual(400);
  });

});
