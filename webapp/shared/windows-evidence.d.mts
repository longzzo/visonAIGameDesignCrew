export function windowsEvidenceFailures(report: unknown, installerSha256: unknown, appSha256: unknown): string[];

export function removalProjectEvidence(report: unknown): { before: string | null; after: string | null; status: "incomplete" | "match" | "mismatch" };
