export type SimpleTaskKind = "summarize" | "tag" | "format" | "extract";
export interface SimpleRouting {
  taskKind: SimpleTaskKind;
  nvidiaEvaluation?: boolean;
  evaluationRetry?: boolean;
}
export function isSimpleTaskKind(value: unknown): value is SimpleTaskKind;
export function classifySimpleRequest(text: unknown, hasImage?: boolean): SimpleTaskKind | null;
