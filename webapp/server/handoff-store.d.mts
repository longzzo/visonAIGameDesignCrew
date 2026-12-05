export type HandoffKind = "objective" | "requirement" | "criterion" | "decision" | "proposal" | "discarded" | "change_claim" | "test_claim" | "error" | "blocker" | "next";
export interface HandoffItem { id: string; kind: HandoffKind; key: string; text: string; source: { messageId: string; line: number; attachmentIds?: string[] }; evidence: "unverified" }
export interface HandoffImage { id: string; name: string; note: string; source: { messageId: string; line: number }; base64: string; bytes: number; sha256: string; mime: "image/png" | "image/jpeg"; width: number; height: number; status: "unverified" }
export interface HandoffMessage { id: string; role: string; text: string }
export interface HandoffWarning { kind: string; messageId: string; description: string }
export interface HandoffSource { title: string; format: "text" | "markdown" | "json"; originalBase64: string; originalHash: string; contentHash: string; messages: HandoffMessage[] }
export interface HandoffAnalysis { jobId: string; status: "running" | "ready" | "applied" | "failed" | "canceled" | "interrupted"; provider: string; model: string; ranges: { messageId: string; startLine: number; endLine: number }[]; estimatedTokens: number; items?: (HandoffItem & { quote: string })[]; limitations?: string; error?: string }
export interface HandoffRecord { schemaVersion: 1; id: string; project: string; revision: number; status: "draft" | "approved"; source: HandoffSource; warnings: HandoffWarning[]; items: HandoffItem[]; links: { url: string; messageId: string; line: number; status: "unverified" }[]; omittedLines: number; approvedIds: string[]; createdAt: number; updatedAt: number; history: unknown[]; analysis?: HandoffAnalysis; attachments?: HandoffImage[] }
export interface HandoffPreview { source: HandoffSource; warnings: HandoffWarning[]; draft: { items: HandoffItem[]; links: HandoffRecord["links"]; omittedLines: number; overLimit: number }; method: string; externalTransmission: false }
export interface HandoffReview { recordRevision: number; canonHash: string; canon: { name: string; exists: boolean; hash: string; text: string; truncated: boolean }[]; conflicts: { itemId: string; otherId: string; otherItemId: string; key: string; text: string }[]; warning: string }
export function approvedHandoffPacket(project: string, id: string, revision: number): { format: string; id: string; revision: number; items: HandoffItem[] };
export function previewHandoff(input: unknown): HandoffPreview;
export interface HandoffLock { locked: boolean; recovering: boolean; canRecover: boolean; ownerKnown?: boolean; alive?: boolean; pid?: number | null; createdAt?: number | null; hash?: string }
export function inspectHandoffStoreLock(project: string): HandoffLock;
export function recoverHandoffStoreLock(project: string, expectedHash: string, confirmed: boolean): { message: string };
export function saveHandoff(project: string, input: unknown, consent: unknown): { record: HandoffRecord; duplicate: boolean };
export function readHandoff(project: string, id: string): HandoffRecord;
export function listHandoffs(project: string): HandoffRecord[];
export function updateHandoff(project: string, id: string, revision: number, items: HandoffItem[]): HandoffRecord;
export function updateHandoffAnalysis(project: string, id: string, revision: number, change: (analysis: any) => any): HandoffRecord;
export function applyHandoffAnalysis(project: string, id: string, revision: number, jobId: string, confirmed: boolean): HandoffRecord;
export function attachHandoffImage(project: string, id: string, revision: number, input: unknown, consent: unknown): Promise<{ record: HandoffRecord; duplicate: boolean }>;
export function reviewHandoff(project: string, id: string, fullDocument?: string): HandoffReview;
export function approveHandoff(project: string, id: string, revision: number, input: unknown): HandoffRecord;
export function rebindRestoredHandoff(input: unknown, sourceProject: string, targetProject: string): HandoffRecord;
export interface HandoffReference { id: string; originalHash: string; revision: number; itemIds: string[] }
export interface HandoffGoalSeed { title: string; objective: string; acceptanceCriteria: string[]; handoff: HandoffReference }
export function normalizeHandoffReference(input: unknown): HandoffReference;
export function approvedHandoffItems(project: string, input: HandoffReference): { reference: HandoffReference; record: HandoffRecord; items: HandoffItem[] };
export function handoffGoalSeed(project: string, id: string, revision: number): HandoffGoalSeed;
export function handoffContext(project: string, input: HandoffReference, maxChars?: number): { notice: string; items: (HandoffItem & { source: HandoffItem["source"] & { handoffId: string; originalHash: string } })[] };

export const requiredHandoffKinds: ReadonlySet<HandoffKind>;
