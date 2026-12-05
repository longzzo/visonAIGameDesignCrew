export function hasOfficeRightsRecord(record: unknown): boolean;
export function inspectOfficeModel(source: unknown, sha256: string): {
  fileMatches: boolean; sha256: string; provider: unknown; taskId: unknown; rightsEvidence: string; commercialUseConfirmed: boolean;
};
export function missingOfficeEvidence(record: unknown): string[];
