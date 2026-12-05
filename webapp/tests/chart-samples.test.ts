import { expect, it } from "vitest";
import { chartSamples } from "../src/lib/chart-samples";

it("같은 구간의 한 행짜리 상승·하락과 처음·마지막 행을 시간 순서대로 유지한다", () => {
  const rows = Array.from({ length: 2000 }, (_, x) => ({ x, y: 10 }));
  rows[3].y = 300;
  rows[4].y = -20;
  const sample = chartSamples(rows);
  const indices = sample.map(point => point.x);
  expect(indices).toEqual([...new Set(indices)].sort((a,b) => a-b));
  expect(indices).toEqual(expect.arrayContaining([0, 3, 4, 1999]));
  expect(sample.length).toBeLessThanOrEqual(400);
  expect(chartSamples(rows.slice(0, 400))).toEqual(rows.slice(0, 400));
});

it("대형 표에서 방금 수정한 중간값도 극값과 함께 순서대로 표시한다", () => {
  const rows = Array.from({length: 2000}, (_, x) => ({x, y: x}));
  const edited = rows[5];
  expect(chartSamples(rows)).not.toContain(edited);
  const sample = chartSamples(rows, edited);
  expect(sample).toEqual([...new Set([...chartSamples(rows), edited])].sort((a, b) => a.x - b.x));
  expect(chartSamples(rows, rows[0])).toEqual(chartSamples(rows));
});
