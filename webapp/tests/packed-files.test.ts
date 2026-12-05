import { expect, it } from "vitest";
import { packedGroup, packedSummary } from "../shared/packed-files";

it("classifies only final file extensions and keeps ambiguous files in the inventory", () => {
  const paths = ["a.PNG", "b.psd", "m.GLB", "v.shadergraph", "glyph.otf", "sound.wav",
    "ui.png.cs", "t.json", "effect.prefab", "Assets/test.png/icon", "fx.asset", "mesh.unknown"];
  expect(paths.map(packedGroup)).toEqual(["이미지", "이미지", "모델·애니메이션", "이펙트·재질",
    "글꼴·영상", "사운드", "코드", "데이터", "씬·프리팹", "기타", "기타", "기타"]);
  expect(packedSummary(paths.slice(-4).map(path => ({ path })))).toBe("씬·프리팹 1개 · 기타 3개");
});
