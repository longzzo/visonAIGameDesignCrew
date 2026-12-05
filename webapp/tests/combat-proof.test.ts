import { expect, it } from "vitest";
import { compareCombat } from "../shared/combat-proof";
import type { SteamCandidateView } from "../shared/steam-release";

const candidate = {
  build: { buildGuid: "current" },
  design: { balance: { pressureWindupTicks: 52 }, packedSha256: "a", balanceSha256: "a" },
  assets: { state: "available", rows: [{ path: "sprite.png", sha256: "image", status: "rights_pending" }] },
} as unknown as SteamCandidateView;

it("실행 기록 없음과 다른 빌드, 다른 시험을 구별한다", () => {
  expect(compareCombat(candidate, "boss")).toEqual(["실행 기록 없음"]);
  expect(compareCombat(candidate, "boss", '{"buildGuid":"old"}')[0]).toContain("GUID 불일치");
  expect(compareCombat(candidate, "vent", '{"buildGuid":"current","warningTick":1,"burstTick":53}')[0]).toContain("시점 확인");
});

it("이미지 파일 일치가 전투 조건이나 권리 승인을 대신하지 않는다", () => {
  const data = { buildGuid: "current", warningTick: 1, burstTick: 53, pressureWarningSprite: "sprite",
    warningSpriteShown: true, warningSpriteHiddenAtImpact: true, warningPath: "sprite.png", warningSha256: "image" };
  const compare = (changes: object) => compareCombat(candidate, "boss", JSON.stringify({...data, ...changes}));
  expect(compare({})[1]).toContain("누락");
  expect(compare({})[2]).toContain("사용권 확인 필요");
  expect(compare({ warningSha256: "different" })[2]).toContain("대조 불가");
  expect(compare({ warningSpriteShown: false })[2]).toContain("표시 기록 없음");
  expect(compare({ burstTick: 54 })[0]).toContain("밸런스 불일치");
  expect(compareCombat({ ...candidate, design: { ...candidate.design, balanceSha256: "b" } }, "boss",
    JSON.stringify(data))[0]).toContain("원본 확인");
});
