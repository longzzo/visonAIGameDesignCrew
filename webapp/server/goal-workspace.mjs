import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const digest = data => crypto.createHash("sha256").update(data).digest("hex");
const reject = message => { throw new Error(message); };
const protectedPart = /^(?:\.git|\.codex|\.claude|\.env(?:\..*)?|node_modules|Library|Temp|Logs|obj|\.vision-engine)$/i;
const protectedFile = /^(?:package(?:-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|manifest\.json|packages-lock\.json|.*\.(?:sln|csproj)|AGENTS\.md|CLAUDE\.md)$/i;

export function safeRelativeFile(value) {
  if (typeof value !== "string" || !value || value.length > 500) reject("파일 경로가 올바르지 않습니다.");
  const relative = value.replace(/\\/g, "/");
  if (relative.split("/").some(part => !part || part === "." || part === ".." || /[<>:"|?*\x00-\x1f]/.test(part)
    || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) reject("허용되지 않는 상대 파일 경로입니다.");
  return relative;
}

export function canonicalWorkdir(workdir) {
  if (typeof workdir !== "string" || !path.isAbsolute(workdir) || !fs.statSync(workdir).isDirectory()) reject("실제 프로젝트 작업 폴더를 선택하세요.");
  return fs.realpathSync.native(workdir);
}

function inspectPath(root, relative) {
  let target = root;
  for (const part of safeRelativeFile(relative).split("/")) {
    target = path.join(target, part);
    try {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) reject("연결 파일·특수 파일에는 목표 변경을 적용할 수 없습니다.");
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return target;
}

export function inGoalScope(relative, scope) {
  const file = safeRelativeFile(relative).toLowerCase();
  return scope.some(value => { const part = safeRelativeFile(value).toLowerCase(); return file === part || file.startsWith(`${part}/`); });
}

function currentHash(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024) reject("파일 형식 또는 크기가 목표 편집 한도를 벗어났습니다.");
    return digest(fs.readFileSync(file));
  } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

/** 승인 범위의 파일 내용과 파일 목록을 함께 해시한다. 읽을 수 없으면 검증 실패다. */
export function snapshotGoalWorkspace(plan, { includeText = false } = {}) {
  const root = canonicalWorkdir(plan.workdir);
  const files = new Map();
  let bytes = 0;
  const walk = relative => {
    if (relative.split("/").some(part => protectedPart.test(part))) reject("승인 범위에 인증·도구 설정·생성 캐시 파일을 넣을 수 없습니다.");
    const file = inspectPath(root, relative);
    if (!fs.existsSync(file)) return;
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) walk(`${relative}/${name}`);
    } else {
      if (files.has(relative)) return;
      if (stat.size > 2 * 1024 * 1024 || bytes + stat.size > 32 * 1024 * 1024 || files.size >= 5000) reject("목표 범위가 너무 큽니다. 수정할 코드 파일/폴더를 좁혀 주세요.");
      const data = fs.readFileSync(file);
      bytes += data.length;
      const item = { path: relative, sha256: digest(data), bytes: data.length };
      if (includeText && !data.includes(0) && data.length < 128 * 1024) {
        try { item.text = new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { /* 원본 해시는 보존 */ }
      }
      files.set(relative, item);
    }
  };
  for (const scope of plan.scope) walk(safeRelativeFile(scope));
  const sorted = [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
  return { workdir: root, capturedAt: Date.now(), revision: digest(JSON.stringify(sorted.map(({ path, sha256 }) => [path, sha256]))), files: sorted };
}

function writeJournal(file, record) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, "w");
  try { fs.writeFileSync(fd, JSON.stringify(record, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

/** 모델은 변경안만 반환한다. 이 호스트 코드만 승인 범위에 실제로 기록한다. */
export function applyGoalChanges(plan, changes, expectedRevision, journalDirectory, signal) {
  const before = snapshotGoalWorkspace(plan);
  if (before.revision !== expectedRevision) reject("구현 도중 파일이 변경되었습니다. 현재 내용을 재확인해야 합니다.");
  if (!Array.isArray(changes) || changes.length > 10) reject("한 번에 최대 10개 파일만 변경할 수 있습니다. 큰 구조 변경은 별도 승인이 필요합니다.");
  const pathKey = value => process.platform === "win32" ? value.toLowerCase() : value;
  const expectedFiles = new Map(before.files.map(file => [pathKey(file.path), file.sha256]));
  const seen = new Set();
  let bytes = 0;
  const proposals = changes.map(change => {
    const relative = safeRelativeFile(change?.path);
    if (!inGoalScope(relative, plan.scope)) reject(`승인 범위 밖 파일: ${relative}`);
    if (relative.split("/").some(part => protectedPart.test(part)) || protectedFile.test(path.basename(relative))) reject(`별도 승인이 필요한 설정·패키지·지침 파일: ${relative}`);
    const identity = relative.toLowerCase();
    if (seen.has(identity)) reject("같은 파일의 중복 변경안입니다.");
    seen.add(identity);
    if (change.operation !== "write" || typeof change.content !== "string" || change.content.includes("\0")) reject("UTF-8 텍스트 작성만 지원합니다. 삭제·이동은 별도 승인이 필요합니다.");
    bytes += Buffer.byteLength(change.content);
    if (bytes > 1024 * 1024) reject("변경안이 너무 큽니다. 목표를 나누어 주세요.");
    const target = inspectPath(before.workdir, relative);
    const oldHash = currentHash(target);
    if ((expectedFiles.get(pathKey(relative)) ?? null) !== oldHash) reject(`변경안 확인 중 외부 수정 감지: ${relative}`);
    if (change.beforeHash !== oldHash) reject(`현재 파일 버전이 변경안과 다릅니다: ${relative}`);
    return { path: relative, target, beforeHash: oldHash, afterHash: digest(change.content), content: change.content };
  });
  const prepared = proposals.filter(item => item.beforeHash !== item.afterHash);
  const unchangedPaths = proposals.filter(item => item.beforeHash === item.afterHash).map(item => item.path);
  signal?.throwIfAborted();
  fs.mkdirSync(journalDirectory, { recursive: true });
  const journalFile = path.join(journalDirectory, "changes.json");
  if (fs.existsSync(journalFile)) reject("이 실행 시도에는 이미 변경 기록이 있습니다. 중복 적용하지 않습니다.");
  const journal = { version: 1, status: "prepared", workdir: before.workdir, beforeRevision: before.revision,
    createdAt: Date.now(), unchangedPaths, changes: prepared.map(({ content, target, ...item }, index) => ({ ...item, backup: item.beforeHash ? `${index}.before` : null, applied: false })) };
  for (const [index, item] of prepared.entries()) {
    if (item.beforeHash) fs.writeFileSync(path.join(journalDirectory, `${index}.before`), fs.readFileSync(item.target), { flag: "wx" });
  }
  writeJournal(journalFile, journal);
  try {
    for (const [index, item] of prepared.entries()) {
      signal?.throwIfAborted();
      const target = inspectPath(before.workdir, item.path);
      if (currentHash(target) !== item.beforeHash) reject(`외부 수정 감지: ${item.path}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const temporary = `${target}.ve-${crypto.randomUUID()}.tmp`;
      try {
        fs.writeFileSync(temporary, item.content, { flag: "wx", encoding: "utf8" });
        inspectPath(before.workdir, item.path);
        if (currentHash(target) !== item.beforeHash) reject(`적용 직전 외부 수정 감지: ${item.path}`);
        fs.renameSync(temporary, target);
      } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
      journal.changes[index].applied = true;
      writeJournal(journalFile, journal);
    }
    const after = snapshotGoalWorkspace(plan);
    for (const item of prepared) expectedFiles.set(pathKey(item.path), item.afterHash);
    const missing = new Set(expectedFiles.keys());
    for (const file of after.files) {
      const key = pathKey(file.path);
      if (expectedFiles.get(key) !== file.sha256) reject(`적용 후 승인 범위에서 예상 밖의 파일 변경을 발견했습니다: ${file.path}`);
      missing.delete(key);
    }
    if (missing.size) reject(`적용 후 승인 범위의 파일이 사라졌습니다: ${missing.values().next().value}`);
    journal.status = "applied";
    journal.afterRevision = after.revision;
    journal.afterFiles = after.files.map(({ path, sha256 }) => ({ path, sha256 }));
    writeJournal(journalFile, journal);
    return { before, after, journal: journalFile, changes: journal.changes };
  } catch (error) {
    journal.status = "interrupted";
    journal.error = String(error.message || error).slice(0, 1000);
    writeJournal(journalFile, journal);
    throw error; // 사용자의 동시 수정을 되돌리지 않는다. 백업과 적용 진행 상태를 보존한다.
  }
}

export function inspectGoalJournal(journalFile) {
  const journal = JSON.parse(fs.readFileSync(journalFile, "utf8"));
  if (journal.version !== 1 || !Array.isArray(journal.changes)) reject("지원하지 않는 변경 기록입니다.");
  const root = canonicalWorkdir(journal.workdir);
  return { ...journal, changes: journal.changes.map(item => {
    const hash = currentHash(inspectPath(root, item.path));
    return { ...item, currentHash: hash, state: hash === item.afterHash ? "applied" : hash === item.beforeHash ? "not_applied" : "conflict" };
  }) };
}
