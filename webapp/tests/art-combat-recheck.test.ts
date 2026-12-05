import { it, expect } from "vitest";
import { digestLog, restoreCombat } from "../shared/combat-archive";
import { countBorder, borderCounts } from "../src/lib/pixel-changes";

it("모서리 중복과 내부를 제외하고 줄 단위로 알파를 센다", () => {
  const count = borderCounts();
  const bytes = (a: number[]) => new Uint8ClampedArray(a.flatMap(x => [0,0,0,x]));
  countBorder(count, bytes([0,0,1,255,0,254]), 3, 3, 0);
  countBorder(count, bytes([255,255,0]), 3, 3, 2);
  expect(count).toEqual({ clear: 3, partial: 2, opaque: 3 });
  const column = borderCounts();
  countBorder(column, bytes([255,255,255]), 1, 3, 0);
  expect(column.opaque).toBe(3);
});

it("원본 두 개만 복원하고 편집한 요약은 신뢰하지 않는다", async () => {
  const text = '\uFEFF{"buildGuid":"id"}\r\n';
  const entry = { text, sha: await digestLog(text) };
  const input = { format:"ve-combat-1", buildGuid:"id", zip:"zip", results:["통과"], files:{boss:entry,vent:entry} };
  const restore = (patch: object) => restoreCombat(JSON.stringify({...input,...patch}), "id","zip");
  expect(await restore({})).toEqual(input.files);
  for (const patch of [{zip:"other"}, {buildGuid:"other"}, {files:{boss:entry}}, {files:{boss:{...entry,text:text.trim()},vent:entry}}]) {
    await expect(restore(patch)).rejects.toThrow();
  }
});
