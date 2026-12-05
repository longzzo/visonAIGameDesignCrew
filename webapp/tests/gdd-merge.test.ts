import { expect, it } from "vitest";
import { mergeGdd } from "../server/gdd-merge";

const base = "# 등대\n\n## 보스\n체력 6\n\n## 배기\n예고 1초\n";

it("서로 다른 절의 변경과 원래 순서를 모두 보존한다", () => {
  const saved = base.replace("체력 6", "체력 7");
  const mine = base.replace("예고 1초", "예고 1.2초");
  expect(mergeGdd(base, saved, mine)).toEqual({ markdown: saved.replace("예고 1초", "예고 1.2초"), conflicts: [] });
});

it("같은 절의 세 버전을 보여 주고 선택 후 독립 변경을 보존한다", () => {
  const saved = base.replace("체력 6", "체력 7").replace("예고 1초", "예고 1.2초");
  const mine = base.replace("체력 6", "체력 8");
  const unresolved = mergeGdd(base, saved, mine);
  expect(unresolved.conflicts).toEqual([{ key: "section:보스", title: "보스", base: "## 보스\n체력 6\n\n",
    saved: "## 보스\n체력 7\n\n", mine: "## 보스\n체력 8\n\n" }]);
  expect(mergeGdd(base, saved, mine, { "section:보스": "mine" }).markdown).toBe(saved.replace("체력 7", "체력 8"));
  expect(mergeGdd(base, saved, mine, { "section:보스": "saved" })).toEqual({ markdown: saved, conflicts: [] });
});

it("CRLF 정본을 유지하고 fenced code와 주석 속의 제목을 절로 나누지 않는다", () => {
  const source = (base.replace("체력 6", "~~~md\n## 배기\n체력 6\n~~~\n<!--\n## 보스\n-->" )).replace(/\n/g, "\r\n");
  const saved = source.replace("체력 6", "체력 7");
  const mine = source.replace("예고 1초", "예고 1.2초").replace(/\r\n/g, "\n");
  expect(mergeGdd(source, saved, mine)).toEqual({ markdown: saved.replace("예고 1초", "예고 1.2초"), conflicts: [] });
});

it("제목 중복과 절 구조가 바뀌는 경우 문서 단위 선택을 요청한다", () => {
  const repeated = base.replace("## 배기", "## 보스");
  expect(mergeGdd(repeated, repeated.replace("체력 6", "체력 7"), repeated.replace("예고 1초", "예고 1.2초")).conflicts[0].key).toBe("document");
  expect(mergeGdd(base, base.replace("체력 6", "체력 7"), base.replace("## 배기", "## 열기")).conflicts[0].key).toBe("document");
  expect(mergeGdd(base, base, base.replace("## 배기", "## 열기")).conflicts).toEqual([]);
});
