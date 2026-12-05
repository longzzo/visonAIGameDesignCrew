export type GameSkillEvidenceKind = "windows" | "frames";

export type GameSkill = {
  id: string; group: "제작" | "검증" | "연결" | "협업"; name: string; version: string; baseline: string;
  mode: "integrated" | "planned"; adapterCode?: string; requiredTools?: string[]; availability: string; license: string; sources: string[];
  owner: string; inputs: string[]; deliverables: string[]; checks: string[]; evidenceKind?: GameSkillEvidenceKind;
};

export type GameSkillEvidence = {
  id: string; label: string; kind: GameSkillEvidenceKind; reference: string; fingerprints: { label: string; value: string }[];
  assetId?: string; href?: string; frameContext?: string;
};

export type GameSkillProof = {
  versionKey: string;
  skillId: string;
  source: GameSkillEvidence;
  at: number;
};

export type GameSkillRow = GameSkill & {
  sourcesAvailable: GameSkillEvidence[];
  proofs: (GameSkillProof & { linked: boolean; currentRecipe: boolean })[];
};
