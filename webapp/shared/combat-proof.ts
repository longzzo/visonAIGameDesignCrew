import { STEAM_ASSET_STATES, type SteamCandidateView } from "./steam-release";

export type CombatTest = "boss" | "vent";
export function compareCombat(candidate: SteamCandidateView, mode: CombatTest, text?: string): string[] {
  if (text === undefined) return ["실행 기록 없음"];
  let data: Record<string, unknown>;
  try { data = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { return ["JSON을 읽을 수 없습니다."]; }
  if (!data?.buildGuid || data.buildGuid !== candidate.build.buildGuid) return ["빌드 GUID 불일치 · 이번 빌드의 실행 기록을 선택하세요."];
  const boss = mode === "boss";
  const start = boss ? data.warningTick : data.warningAtTick;
  const end = boss ? data.burstTick : data.burstAtTick;
  if (typeof start !== "number" || typeof end !== "number" || !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) || start < 0 || end <= start) return ["공격 예고·발동 시점 확인 필요"];
  const { design, assets } = candidate;
  const expected = boss ? design.balance?.pressureWindupTicks : design.balance?.ventWarningTicks;
  const ticks = end - start;
  const timing = expected === undefined || !design.packedSha256 || design.packedSha256 !== design.balanceSha256
    ? "밸런스 원본 확인 필요" : ticks === expected ? "수록 밸런스 일치" : "수록 밸런스 불일치";
  const checks = boss ? ["centerLocked", "chargeFollowedWave", "waveCanceledOnDefeat", "oneHitPerWave",
    "staticBoundaryVisible", "highContrastBoundary", "highContrastCharge"] :
    ["laneHeldWhenPlayerMoved", "warningBeforeDamage", "retryRestored", "finalEmberStoppedVents", "warningAudio", "burstAudio", "highContrastLane"];
  const damage = boss ? data.damageInside === 1 && data.damageOutside === 0 && data.damageDodging === 0
    : data.hitsInLane === 1 && data.hitsOutside === 0 && data.hitsWhileDodging === 0 && data.totalHitsAfterBurst === 1;
  const result = ["빌드 GUID 일치 · 예고 " + ticks + "틱 · " + timing,
    damage && checks.every(key => data[key] === true) ? "피격·회피와 연출 조건 일치" : "피격·회피 또는 연출 조건 누락·불일치"];
  if (boss) {
    const matches = assets.rows.filter(row => row.path === data.warningPath && row.sha256 === data.warningSha256);
    if (typeof data.pressureWarningSprite !== "string" || !data.pressureWarningSprite.trim() || data.warningSpriteShown !== true) result.push("예고 이미지 표시 기록 없음");
    else if (data.warningSpriteHiddenAtImpact !== true) result.push("공격 발동 시 이미지가 사라지는지 확인 필요");
    else if (assets.state !== "available" || matches.length !== 1) result.push("표시 기록과 수록 이미지의 경로·해시 대조 불가");
    else result.push("표시·숨김 기록과 수록 이미지 일치 · " + STEAM_ASSET_STATES[matches[0].status], matches[0].path, matches[0].sha256);
  }
  return result;
}
