export const BATTLE_BALANCE_FILE = "BattleBalance.json";
export const BATTLE_BALANCE_ASSET = `Assets/Resources/VisionEngine/${BATTLE_BALANCE_FILE}`;

export type BattleBalance = { schema: 1; pressureWindupTicks: number; ventWarningTicks: number };
export const BATTLE_TICKS = { min: 36, max: 180, perSecond: 60 } as const;

export function parseBattleBalance(content: string): BattleBalance | null {
  try {
    const value = JSON.parse(content.replace(/^\uFEFF/, ""));
    const valid = (ticks: unknown) => typeof ticks === "number" && Number.isInteger(ticks)
      && ticks >= BATTLE_TICKS.min && ticks <= BATTLE_TICKS.max;
    return value?.schema === 1 && valid(value.pressureWindupTicks) && valid(value.ventWarningTicks) ? value : null;
  } catch { return null; }
}

export type SteamDesignReview = {
  id: string;
  mode: "team" | "test";
  reviewer: string;
  note: string;
  at: number;
  gddSha256: string;
  balanceSha256: string;
  packedGuid: string;
  inventorySha256: string;
};
export const STEAM_DESIGN_LABELS = {
  legacy: "별도 전투 밸런스 파일을 사용하지 않는 빌드",
  unlinked: "원래 작업 PC 빌드 연결 필요",
  missing: "기획서와 전투 밸런스 원본 확인 필요",
  mismatch: "빌드 수록본과 현재 전투 밸런스 파일이 다름",
  pending: "기획서와 전투 밸런스 검토 대기",
  changed: "설계 자료 변경 · 재검토 필요",
  damaged: "보관된 검토 원본을 확인할 수 없음",
  test: "기능 시험 기록 · 팀 확인 필요",
  current: "현재 빌드의 설계 자료 팀 확인 완료",
};
export type SteamDesignView = {
  state: keyof typeof STEAM_DESIGN_LABELS;
  gddSha256?: string;
  balanceSha256?: string;
  packedSha256?: string;
  balance?: BattleBalance;
  canReview: boolean;
};
