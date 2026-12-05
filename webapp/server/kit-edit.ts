import { BATTLE_BALANCE_ASSET, BATTLE_BALANCE_FILE, parseBattleBalance } from "../shared/steam-design.ts";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual, TextDecoder } from "node:util";
import { acquireWorkspaceLease } from "./workspace-lease.mjs";
import { mergeDataFile, verifyDataContent, type DataConflict } from "./data-merge.ts";

const CONTENT_LIMIT = 300_000;
const FILE_BYTE_LIMIT = CONTENT_LIMIT * 4;
const missingVersion = null;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface DataSnapshot { content: string | null; version: string | null }
export class DataEditError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function verifyBattleBalanceFile(relative: string, content: string) {
  const file = path.normalize(relative);
  const matches = process.platform === "win32"
    ? file.replace(/[ .]+$/, "").toLowerCase() === BATTLE_BALANCE_FILE.toLowerCase()
    : file === BATTLE_BALANCE_FILE;
  if (!matches) return;
  if (Buffer.byteLength(content, "utf8") > 16 * 1024)
    throw new DataEditError("전투 밸런스 파일은 16 KiB까지 저장할 수 있습니다.");
  if (!parseBattleBalance(content))
    throw new DataEditError("전투 밸런스에는 schema 1과 36~180틱 사이의 정수 예고 시간이 필요합니다.");
}

function version(content: string | null): string | null {
  return content === null ? missingVersion : createHash("sha256").update(content, "utf8").digest("hex");
}

function folder(parent: string, create: boolean): boolean {
  let meta = fs.lstatSync(parent, { throwIfNoEntry: false });
  if (!meta && create) {
    fs.mkdirSync(parent);
    meta = fs.lstatSync(parent);
  }
  if (!meta) return false;
  if (meta.isSymbolicLink() || !meta.isDirectory()) throw new DataEditError("게임 데이터 폴더 형식을 확인하세요.");
  return true;
}

function resolveFile(projectDir: string, relative: string, create = false): string | null {
  const parts = relative.split("/");
  if (!/\.(json|csv)$/i.test(relative) || relative.length > 180
    || parts.some(part => !part || !/^[\w .()가-힣-]+$/.test(part) || part.includes("..") || /[ .]$/.test(part)
      || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part))) throw new DataEditError("JSON 또는 CSV 데이터 경로를 확인하세요.");
  if (!folder(projectDir, false)) throw new DataEditError("프로젝트를 찾을 수 없습니다.", 404);
  let current = path.join(projectDir, "kit");
  if (!folder(current, create)) return null;
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    if (!folder(current, create)) return null;
  }
  return path.join(current, parts[parts.length - 1]);
}

function snapshot(file: string | null): DataSnapshot {
  const meta = file ? fs.lstatSync(file, { throwIfNoEntry: false }) : undefined;
  if (!file || !meta) return { content: null, version: missingVersion };
  if (!meta.isFile() || meta.isSymbolicLink() || meta.nlink !== 1 || meta.size > FILE_BYTE_LIMIT)
    throw new DataEditError("편집할 수 있는 UTF-8 일반 파일인지 확인하세요.");
  let content;
  try { content = utf8.decode(fs.readFileSync(file)); } catch { throw new DataEditError("데이터 파일의 UTF-8 인코딩을 확인하세요."); }
  if (content.length > CONTENT_LIMIT) throw new DataEditError("파일이 편집 한도를 넘습니다.");
  return { content, version: version(content) };
}

export function readKitEdit(projectDir: string, relative: string): DataSnapshot {
  return snapshot(resolveFile(projectDir, relative));
}

function saveData(pathname: string, content: string) {
  const stage = path.join(path.dirname(pathname), ".data-" + randomUUID() + ".tmp");
  try {
    const fd = fs.openSync(stage, "wx");
    try { fs.writeFileSync(fd, content, "utf8"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(stage, pathname);
  } finally {
    if (fs.existsSync(stage)) fs.unlinkSync(stage);
  }
}

export function transferBattleBalance(projectDir: string, input: {
  workdir: string; action: string; sourceVersion: string; targetVersion?: string; undoVersion?: string;
}) {
  if (!["preview", "apply", "undo"].includes(input.action) || typeof input.workdir !== "string" || !path.isAbsolute(input.workdir))
    throw new DataEditError("Unity 프로젝트의 절대 경로를 입력하세요.");
  const root = fs.realpathSync.native(input.workdir);
  const target = path.join(root, BATTLE_BALANCE_ASSET);
  const lease = input.action !== "preview" ? acquireWorkspaceLease(root, {action: "battle-balance"}) : null;
  try {
    for (const relative of ["ProjectSettings", "Assets", "Assets/Resources", "Assets/Resources/VisionEngine"]) {
      if (!folder(path.join(root, relative), false)) throw new DataEditError("전투 밸런스가 있는 Unity 프로젝트를 선택하세요.");
    }
    const editor = snapshot(path.join(root, "ProjectSettings/ProjectVersion.txt")).content;
    if (!editor || !/^m_EditorVersion: [\d.]+[abfp]\d+/m.test(editor)) throw new DataEditError("Unity 프로젝트 버전을 확인하세요.");
    const source = readKitEdit(projectDir, BATTLE_BALANCE_FILE);
    if (!source.content || source.version !== input.sourceVersion) throw new DataEditError("앱 저장본이 변경됐습니다. 최신 값을 다시 확인하세요.", 409);
    verifyBattleBalanceFile(BATTLE_BALANCE_FILE, source.content);
    const current = snapshot(target);
    const before = current.content && parseBattleBalance(current.content);
    if (!before) throw new DataEditError("Unity에서 기존 전투 밸런스 파일을 확인하세요.");
    const after = parseBattleBalance(source.content)!;
    const timingFields = new Set(["schema", "pressureWindupTicks", "ventWarningTicks"]);
    const savedJson = new Map(Object.entries(after)), unityJson = new Map(Object.entries(before));
    const keys = new Set([...savedJson.keys(), ...unityJson.keys()]);
    const changedExtras = [...keys].filter(key => !timingFields.has(key) &&
      !isDeepStrictEqual(savedJson.get(key), unityJson.get(key)));
    if (changedExtras.length) throw new DataEditError(
      "전투 예고 외 설정이 다릅니다. 앱과 Unity의 원본 JSON에서 다음 항목을 대조하세요. " + changedExtras.join(", "), 409);
    const receipt = path.join(projectDir, "balance-undo-" + version(JSON.stringify([fs.realpathSync.native(projectDir),root])) + ".json");
    let undo: {version:string; pressure:number; vent:number} | undefined;
    const old = snapshot(receipt);
    if (old.content && current.version === source.version) {
      const saved = JSON.parse(old.content);
      const prior = typeof saved.text === "string" && parseBattleBalance(saved.text);
      if (prior && saved.applied === current.version && saved.hash === version(saved.text) &&
          isDeepStrictEqual({...prior,pressureWindupTicks:after.pressureWindupTicks,ventWarningTicks:after.ventWarningTicks},after)) {
        undo = {version:old.version!,pressure:prior.pressureWindupTicks,vent:prior.ventWarningTicks};
        if (input.action === "undo" && input.undoVersion === old.version) {
          verifyBattleBalanceFile(BATTLE_BALANCE_FILE,saved.text);
          saveData(target,saved.text);
          if (snapshot(target).version !== saved.hash) throw new DataEditError("Unity 원복 결과를 확인하세요.");
          fs.unlinkSync(receipt);
          return {workdir:root,before,after:prior,targetVersion:saved.hash,sourceVersion:source.version,undo:undefined};
        }
      }
    }
    if (input.action === "undo") throw new DataEditError("적용 후 파일 또는 복원 기록이 변경됐습니다. 다시 비교하세요.",409);
    if (input.action === "apply") {
      if (current.version !== input.targetVersion) throw new DataEditError("Unity 파일이 변경됐습니다. 다시 비교하세요.", 409);
      if (source.version !== current.version) {
        verifyBattleBalanceFile(BATTLE_BALANCE_FILE,current.content!);
        const bytes=JSON.stringify({text:current.content,hash:current.version,applied:source.version,request:randomUUID()});
        saveData(receipt,bytes);
        saveData(target, source.content);
        undo={version:version(bytes)!,pressure:before.pressureWindupTicks,vent:before.ventWarningTicks};
      }
      if (snapshot(target).version !== source.version) throw new DataEditError("Unity 파일의 저장 결과를 확인하지 못했습니다.");
    }
    return { workdir: root, before, after, targetVersion: current.version, sourceVersion: source.version,undo };
  } finally { lease?.release(); }
}

interface Request {
  base?: unknown;
  baseVersion?: unknown;
  content?: unknown;
  conflictVersion?: unknown;
  choices?: unknown;
}

export type DataWrite =
  | { ok: true; data: DataSnapshot; merged: boolean }
  | { ok: false; battlePreview?: string; currentVersion: string | null; conflicts: DataConflict[]; error: string };

export function saveKitEdit(projectDir: string, relative: string, input: Request): DataWrite {
  if (typeof input?.content !== "string" || input.content.length > CONTENT_LIMIT
    || !(input.base === null || typeof input.base === "string" && input.base.length <= CONTENT_LIMIT)
    || version(input.base) !== input.baseVersion) throw new DataEditError("저장 요청의 원본 버전을 다시 확인하세요.");
  try { verifyDataContent(relative, input.content); }
  catch { throw new DataEditError("JSON 또는 CSV 문법을 먼저 확인하세요."); }

  verifyBattleBalanceFile(relative, input.content);
  const lease = acquireWorkspaceLease(projectDir, { action: "kit-data", relative });
  try {
    const current = readKitEdit(projectDir, relative);
    const picked = input.conflictVersion === current.version && input.choices && typeof input.choices === "object"
      ? input.choices as Record<string, "mine" | "saved"> : {};
    let result = mergeDataFile(relative, input.base, current.content, input.content, picked);
    if (result.conflicts.length > 60) {
      const choice = Object.prototype.hasOwnProperty.call(picked, "file") ? picked.file : null;
      if (choice === "mine" || choice === "saved") result = { content: choice === "mine" ? input.content : current.content, conflicts: [] };
      else result.conflicts = [{
        key: "file", path: "파일 전체 · 충돌 60개 초과",
        base: (input.base ?? "(없음)").slice(0, 1800),
        saved: (current.content ?? "(없음)").slice(0, 1800),
        mine: input.content.slice(0, 1800),
      }];
    }
    if (result.conflicts.length) return {
      ...(relative === BATTLE_BALANCE_FILE && result.content && result.content.length <= 16384 &&
        result.conflicts.every(item => ['["pressureWindupTicks"]','["ventWarningTicks"]'].includes(item.key))
        ? { battlePreview: result.content } : {}),
      ok: false, currentVersion: current.version, conflicts: result.conflicts, error: "같은 값의 변경을 확인하고 저장할 쪽을 선택하세요.",
    };
    // 동료가 충돌한 칸을 되돌리면 자동 병합이 가능해져도 예전 선택을 대신 결정할 수 없다.
    if (input.conflictVersion !== undefined && input.conflictVersion !== current.version) {
      return {
        ok:false, currentVersion:current.version, error:"충돌이 해소됐습니다. 최신 파일과 합친 결과를 다시 확인하세요.",
        conflicts:[{key:"recheck",path:"변경된 파일 전체 · 다시 선택",
          base:input.base ?? "(없음)",saved:current.content ?? "(없음)",mine:result.content ?? "(없음)"}],
      };
    }
    if (picked.recheck === "saved") return {ok:true,data:current,merged:true};
    if (result.content !== null && result.content !== input.content) verifyBattleBalanceFile(relative, result.content);
    if (result.content !== current.content && result.content !== null) {
      if (result.content.length > CONTENT_LIMIT) throw new DataEditError("병합한 파일이 편집 한도를 넘습니다.");
      saveData(resolveFile(projectDir, relative, true)!, result.content);
    }
    return { ok: true, data: { content: result.content, version: version(result.content) },
      merged: current.version !== input.baseVersion };
  } finally { lease.release(); }
}
