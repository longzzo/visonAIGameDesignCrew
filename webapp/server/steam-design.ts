import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { BATTLE_BALANCE_ASSET, BATTLE_BALANCE_FILE, parseBattleBalance, type SteamDesignReview, type SteamDesignView } from "../shared/steam-design.ts";
import type { WindowsBuildReceipt } from "../shared/build-workers.ts";
import type { SteamCandidate } from "../shared/steam-release.ts";
import { readKitEdit } from "./kit-edit.ts";

const hash = /^[a-f0-9]{64}$/;
const token = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const isHash = (value: unknown): value is string => typeof value === "string" && hash.test(value);
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const limit = (kind: "gdd" | "balance") => kind === "gdd" ? 512 * 1024 : 16 * 1024;
const packedBalance = (receipt?: WindowsBuildReceipt) => receipt?.inventory?.assets.find(asset => asset.path === BATTLE_BALANCE_ASSET);

function regular(file: string, max: number) {
  const meta = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!meta?.isFile() || meta.nlink !== 1 || meta.size < 1 || meta.size > max) throw new Error("설계 원본 경로와 크기를 확인하세요.");
  const bytes = fs.readFileSync(file);
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  if (!text.trim()) throw new Error("설계 원본의 내용을 확인하세요.");
  return { bytes, sha256: digest(bytes) };
}

function snapshotPath(folder: string, kind: "gdd" | "balance", sha256: string) {
  if (!isHash(sha256)) throw new Error("설계 버전 지문을 확인하세요.");
  return path.join(folder, `design-${sha256}${kind === "gdd" ? ".md" : ".json"}`);
}

export function readDesignSnapshot(folder: string, kind: "gdd" | "balance", sha256: string) {
  const original = regular(snapshotPath(folder, kind, sha256), limit(kind));
  if (original.sha256 !== sha256) throw new Error("보관한 설계 파일의 지문이 일치하지 않습니다.");
  return original.bytes;
}

function snapshot(folder: string, kind: "gdd" | "balance", source: { bytes: Buffer; sha256: string }) {
  const file = snapshotPath(folder, kind, source.sha256);
  if (fs.lstatSync(file, { throwIfNoEntry: false })) {
    readDesignSnapshot(folder, kind, source.sha256);
    return;
  }
  const stage = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(stage, source.bytes, { flag: "wx" });
    fs.renameSync(stage, file);
  } finally { fs.rmSync(stage, { force: true }); }
}

export function readCurrentDesign(projectDirectory: string) {
  try {
    const current = readKitEdit(projectDirectory, BATTLE_BALANCE_FILE);
    if (!current.content || !current.version) return null;
    const bytes = Buffer.from(current.content, "utf8");
    if (bytes.length > limit("balance")) return null;
    const value = parseBattleBalance(current.content);
    if (!value) return null;
    const gdd = regular(path.join(projectDirectory, "GDD.md"), limit("gdd"));
    return { gdd, balance: { bytes, sha256: current.version }, settings: { schema: 1 as const,
      pressureWindupTicks: value.pressureWindupTicks, ventWarningTicks: value.ventWarningTicks } };
  } catch { return null; }
}

export type DesignInputs = ReturnType<typeof readCurrentDesign>;

export function designRecordsValid(reviews: unknown): boolean {
  if (reviews === undefined) return true;
  return Array.isArray(reviews) && reviews.length <= 12 && new Set(reviews.map(entry => entry?.id)).size === reviews.length && reviews.every(entry => entry
    && typeof entry.id === "string" && token.test(entry.id) && (entry.mode === "team" || entry.mode === "test")
    && typeof entry.reviewer === "string" && entry.reviewer.length <= 64 && typeof entry.note === "string" && entry.note.length <= 1200
    && Number.isSafeInteger(entry.at) && entry.at > 0 && isHash(entry.gddSha256) && isHash(entry.balanceSha256) && isHash(entry.inventorySha256)
    && typeof entry.packedGuid === "string" && /^[a-f0-9]{32}$/.test(entry.packedGuid));
}

export function designRequired(candidate: SteamCandidate) { return Boolean(packedBalance(candidate.build) || candidate.designReviews?.length); }

export function designView(candidate: SteamCandidate, folder: string, receipt?: WindowsBuildReceipt, inputs?: DesignInputs): SteamDesignView {
  if (!designRequired(candidate) && !packedBalance(receipt)) return { state: "legacy", canReview: false };
  const packed = packedBalance(receipt);
  if (!packed || !receipt?.inventory) return { state: "unlinked", canReview: false };
  if (!inputs) return { state: "missing", canReview: false, packedSha256: packed.sha256 };
  const current = { gddSha256: inputs.gdd.sha256, balanceSha256: inputs.balance.sha256, packedSha256: packed.sha256, balance: inputs.settings };
  if (inputs.balance.sha256 !== packed.sha256) return { ...current, state: "mismatch", canReview: false };
  const recent = candidate.designReviews?.at(-1);
  if (!recent) return { ...current, state: "pending", canReview: true };
  if (recent.gddSha256 !== current.gddSha256 || recent.balanceSha256 !== current.balanceSha256 || recent.packedGuid !== packed.guid
    || recent.inventorySha256 !== receipt.inventory.sha256) return { ...current, state: "changed", canReview: true };
  try {
    readDesignSnapshot(folder, "gdd", recent.gddSha256);
    readDesignSnapshot(folder, "balance", recent.balanceSha256);
  } catch { return { ...current, state: "damaged", canReview: true }; }
  return { ...current, state: recent.mode === "team" ? "current" : "test", canReview: true };
}

export function saveDesignReview(folder: string, receipt: WindowsBuildReceipt, inputs: NonNullable<DesignInputs>, entry: Pick<SteamDesignReview, "mode" | "reviewer" | "note" | "at">): SteamDesignReview {
  const asset = packedBalance(receipt);
  if (!asset || !receipt.inventory || asset.sha256 !== inputs.balance.sha256) throw new Error("빌드 수록 전투 밸런스가 현재 원본과 일치해야 합니다.");
  snapshot(folder, "gdd", inputs.gdd);
  snapshot(folder, "balance", inputs.balance);
  return { ...entry, id: randomUUID(), gddSha256: inputs.gdd.sha256, balanceSha256: inputs.balance.sha256, packedGuid: asset.guid, inventorySha256: receipt.inventory.sha256 };
}
