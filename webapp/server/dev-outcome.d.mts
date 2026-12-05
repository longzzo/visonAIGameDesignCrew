export interface DevCompletion {
  kind: "done";
  ok: boolean;
  responseStatus: "complete" | "incomplete";
  implementation: "read_only" | "unverified";
  textProvider?: string;
  verification: "not_run";
  final: string;
}
export function responseComplete(result: unknown): boolean;
export function readReviewClaim(text: unknown): "missing" | "negative" | "conditional" | "positive";
export function devCompletion(result: unknown, engine?: string): DevCompletion;
export function meetingCompletion(stages: Record<string, unknown>, engine?: string): DevCompletion & { verdict: string; incomplete: string[]; reviewClaim: string };
