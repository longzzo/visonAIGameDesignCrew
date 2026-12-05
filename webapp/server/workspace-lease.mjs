import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canonicalWorkdir, digest } from "./goal-workspace.mjs";

const identityOf = value => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
const retryDelay = new Int32Array(new SharedArrayBuffer(4));
function filesystemUpdate(action) {
  for (let attempt = 0; ; attempt++) {
    try { return action(); }
    catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= 20) throw error;
      // 다른 프로세스의 짧은 읽기 핸들·백신 검사만 기다린다. 기존 기록을 지우는 대체 경로는 없다.
      Atomics.wait(retryDelay, 0, 0, 5);
    }
  }
}
function stateFiles(file, token) {
  const prefix = `${path.basename(file)}.${token}.`;
  return fs.readdirSync(path.dirname(file)).filter(name => name.startsWith(prefix) && /^\d+\.state$/.test(name.slice(prefix.length)))
    .map(name => ({ file: path.join(path.dirname(file), name), sequence: Number(name.slice(prefix.length, -6)) }))
    .sort((a, b) => b.sequence - a.sequence);
}
function readLease(file) {
  const record = JSON.parse(fs.readFileSync(file, "utf8"));
  const latest = stateFiles(file, record.token)[0];
  if (!latest) return record;
  const state = JSON.parse(fs.readFileSync(latest.file, "utf8"));
  if (state.token !== record.token || state.sequence !== latest.sequence) throw new Error("실행 잠금 상태 기록이 일치하지 않습니다.");
  return { ...record, ...(state.childPid !== undefined ? { childPid: state.childPid } : {}), externalPending: state.externalPending };
}
function clearStates(file, token) {
  for (const state of stateFiles(file, token)) {
    try { filesystemUpdate(() => fs.unlinkSync(state.file)); } catch { /* 종료된 상태 파일은 다음 실행의 다른 토큰에 영향을 주지 않는다. */ }
  }
}
export function workspaceContains(parent, child) {
  const relative = path.relative(identityOf(parent), identityOf(child));
  return !relative || relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}


const sceneManager = Symbol("scene-manager");
const sceneDir = () => path.join(os.homedir(), ".vision-engine-scene-owners");
const sceneFile = root => path.join(sceneDir(), digest(identityOf(root)) + ".json");
function sceneState(file) {
  const state = JSON.parse(filesystemUpdate(() => fs.readFileSync(file, "utf8")));
  if (sceneFile(state.root) !== file || !Array.isArray(state.rows) ||
      !state.rows.every(row => typeof row.scene === "string" && typeof row.person === "string" &&
        Number.isSafeInteger(row.until) && row.revision && Array.isArray(row.history)))
    throw Error("씬 담당 기록이 손상됐습니다. 기록을 복구한 뒤 다시 시도하세요.");
  return state;
}
function checkSceneOwners(root) {
  if (!fs.existsSync(sceneDir())) return;
  for (const name of fs.readdirSync(sceneDir()).filter(n => /^[a-f0-9]{64}\.json$/.test(n))) {
    const state = sceneState(path.join(sceneDir(), name));
    if (!workspaceContains(root,state.root) && !workspaceContains(state.root,root)) continue;
    const active = state.rows.find(row => row.until > Date.now());
    if (active) throw Error("씬 담당자가 작업 중입니다. 게임 데이터 → Unity 씬 담당에서 확인하세요. " + active.scene);
  }
}
function sceneList(root) {
  const result = [];
  let scanned = 0;
  function walk(folder,depth) {
    const dir = path.join(root,folder);
    if (fs.lstatSync(dir).isSymbolicLink()) throw Error("연결 폴더는 지원하지 않습니다.");
    for (const item of fs.readdirSync(dir,{withFileTypes:true})) {
      if (++scanned > 100000 || depth > 48) throw Error("씬 검색 범위가 너무 큽니다.");
      const relative = folder+"/"+item.name;
      if (item.isDirectory()) walk(relative,depth+1);
      if (item.isFile() && /\.unity$/i.test(item.name)) result.push(relative);
    }
  }
  walk("Assets",0);
  return result.sort();
}
function stampScene(root,scene) {
  const hash = crypto.createHash("sha256");
  for (const suffix of ["",".meta"]) {
    const file = path.join(root,scene+suffix);
    if (suffix && !fs.existsSync(file)) continue;
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 64*1024*1024 || fs.realpathSync.native(file)!==file)
      throw Error("일반 씬과 메타 파일만 확인할 수 있습니다. 최대 64MB입니다.");
    hash.update(crypto.createHash("sha256").update(fs.readFileSync(file)).digest());
  }
  return hash.digest("hex");
}
export function manageScene(body) {
  const {workdir,action,revision,stamp} = body;
  if (typeof workdir !== "string" || /^[\\/]{2}/.test(workdir)) throw Error("로컬 Unity 폴더를 선택하세요.");
  const root = canonicalWorkdir(workdir);
  if (!fs.existsSync(path.join(root,"ProjectSettings","ProjectVersion.txt"))) throw Error("Unity 프로젝트 최상위 폴더를 입력하세요.");
  const lease = action==="read" ? null : acquireWorkspaceLease(root,sceneManager);
  try {
    const file = sceneFile(root);
    const state = fs.existsSync(file) ? sceneState(file) : {root,rows:[]};
    const available = sceneList(root);
    const scenes = [...new Set([...available,...state.rows.map(r=>r.scene)])];
    const scene = body.scene || (action==="read" && scenes[0]);
    if (!scenes.includes(scene)) throw Error("Assets 안에서 씬을 찾지 못했습니다.");
    const old = state.rows.find(r=>r.scene===scene);
    const current = available.includes(scene) ? stampScene(root,scene) : null;
    const now = Date.now(), active = old?.until>now;
    function result(row) {
      return {root,scene,stamp:current,row,active:row?.until>now,scenes,
        reserved:state.rows.filter(r=>r.until>now).map(r=>r.scene)};
    }
    if (action==="read") return result(old);
    if ((old?.revision ?? null)!==revision || stamp!==current)
      throw Error("파일이나 담당 기록이 바뀌었습니다. 새로 읽고 다시 확인하세요.");
    if (!(active ? ["renew","release","transfer"] : ["claim"]).includes(action))
      throw Error("이미 배정됐거나 만료됐습니다. 새로 읽어 주세요.");
    if (!current && action!=="release") throw Error("파일이 없어 배정할 수 없습니다.");
    if (active && current!==old.stamp && body.reviewed!==true) throw Error("변경된 파일 상태를 먼저 확인하세요.");
    const person = action==="release" || action==="renew" ? old.person : body.person?.trim();
    if (typeof person!=="string" || !person || person.length>60 || (action==="transfer" && person===old.person))
      throw Error("새 담당자 이름을 입력하세요.");
    const hours = body.hours;
    if (![1,4,8,24].includes(hours)) throw Error("작업 시간을 선택하세요.");
    const event = {person,action,at:now,until:action==="release"?0:now+hours*3600000,stamp:current};
    const row = {...event,revision:crypto.randomUUID(),scene,history:[event,...(old?.history||[])].slice(0,30)};
    state.rows = [...state.rows.filter(r=>r.scene!==scene),row];
    fs.mkdirSync(sceneDir(),{recursive:true,mode:0o700});
    const tmp = file+"."+row.revision+".tmp";
    fs.writeFileSync(tmp,JSON.stringify(state),{flag:"wx",mode:0o600,flush:true});
    filesystemUpdate(()=>fs.renameSync(tmp,file));
    return result(row);
  } finally { lease?.release(); }
}

export function processIsAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true; // 알 수 없는 소유자를 죽은 것으로 추정하지 않는다.
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

/** 동일 작업 폴더는 앱·프로젝트 ID가 달라도 한 호스트 실행기만 기록한다. */
export function acquireWorkspaceLease(workdir, owner) {
  const root = canonicalWorkdir(workdir);
  const locks = path.join(os.tmpdir(), "vision-engine-workspace-leases");
  fs.mkdirSync(locks, { recursive: true });
  if (fs.lstatSync(locks).isSymbolicLink()) throw new Error("실행 잠금 경로가 올바르지 않습니다.");
  const identity = process.platform === "win32" ? root.toLowerCase() : root;
  const file = path.join(locks, `${digest(identity)}.json`);
  if (fs.existsSync(`${file}.recovery`)) throw new Error("프로젝트 실행 잠금 복구 중입니다.");
  const token = crypto.randomUUID();
  const record = { token, pid: process.pid, workdir: root, owner, startedAt: Date.now() };
  const prepared = `${file}.${token}.tmp`;
  const fd = fs.openSync(prepared, "wx");
  try { fs.writeFileSync(fd, JSON.stringify(record)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  // 완성된 JSON을 배타적으로 공개해 다른 프로세스가 반쪽 기록을 읽지 않게 한다.
  try { fs.linkSync(prepared, file); }
  catch (error) {
    if (error.code === "EEXIST") throw new Error("이 프로젝트 폴더의 다른 실행 또는 복구가 필요한 실행 잠금이 있습니다.");
    throw error;
  } finally { filesystemUpdate(() => fs.unlinkSync(prepared)); }
  if (fs.existsSync(`${file}.recovery`)) { filesystemUpdate(() => fs.unlinkSync(file)); throw new Error("프로젝트 실행 잠금 복구 중입니다."); }
  // 먼저 자신의 기록을 공개하고 겹치는 기록을 검사한다. 동시 획득은 한쪽 이상이 거부된다.
  // 검사 전에 기록을 지우지 않으므로 부모·자식의 경쟁에서도 둘 다 성공할 수 없다.
  try {

    for (const name of fs.readdirSync(locks)) {
      const candidate = path.join(locks, name);
      if (candidate === file || !/^[a-f0-9]{64}\.json$/.test(name)) continue;
      let other;
      try { other = JSON.parse(filesystemUpdate(() => fs.readFileSync(candidate, "utf8"))); }
      catch (error) { if (error.code === "ENOENT") continue; throw new Error("다른 실행 잠금 기록을 확인할 수 없습니다. 잠시 뒤 다시 시도하세요."); }
      if (typeof other.workdir !== "string" || !path.isAbsolute(other.workdir)) throw new Error("다른 실행 잠금의 작업 경로를 확인할 수 없습니다.");
      if (workspaceContains(root, other.workdir) || workspaceContains(other.workdir, root)) throw new Error(`상위 또는 하위 폴더에 다른 실행 잠금이 있습니다: ${other.workdir}`);
    }
    if (owner !== sceneManager) checkSceneOwners(root);
  } catch (error) { filesystemUpdate(() => fs.unlinkSync(file)); throw error; }
  const amend = patch => {
    const current = readLease(file);
    if (current.token !== token) throw new Error("실행 잠금의 소유자가 변경되었습니다.");
    const sequence = (stateFiles(file, token)[0]?.sequence || 0) + 1;
    const updated = { ...current, ...patch };
    const state = { token, sequence, childPid: updated.childPid, externalPending: updated.externalPending || null };
    const temporary = `${file}.${crypto.randomUUID()}.tmp`; const childFd = fs.openSync(temporary, "wx");
    try { fs.writeFileSync(childFd, JSON.stringify(state)); fs.fsyncSync(childFd); } finally { fs.closeSync(childFd); }
    // 읽히는 파일을 덮어쓰지 않는다. 완성된 다음 상태를 새 이름으로 공개한다.
    try { filesystemUpdate(() => fs.linkSync(temporary, `${file}.${token}.${sequence}.state`)); }
    finally { filesystemUpdate(() => fs.unlinkSync(temporary)); }
  };
  return { ...record, file, trackChild(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("자식 프로세스 PID를 확인하세요.");
    amend({ childPid: pid });
  }, externalPending(operation) {
    amend({ externalPending: operation ? { ...operation, at: Date.now() } : null });
  }, release() {
    const current = readLease(file);
    if (current.token !== token) throw new Error("실행 잠금의 소유자가 변경되었습니다.");
    if (current.externalPending) throw new Error("외부 도구의 종료가 확인되지 않아 실행 잠금을 유지합니다.");
    filesystemUpdate(() => fs.unlinkSync(file));
    clearStates(file, token);
  } };
}

export function inspectWorkspaceLease(workdir) {
  const root = canonicalWorkdir(workdir);
  const identity = process.platform === "win32" ? root.toLowerCase() : root;
  const file = path.join(os.tmpdir(), "vision-engine-workspace-leases", `${digest(identity)}.json`);
  if (!fs.existsSync(file)) return null;
  const record = readLease(file);
  const ownerAlive = processIsAlive(record.pid), childAlive = record.childPid !== undefined && processIsAlive(record.childPid);
  return { ...record, ownerAlive, childAlive, alive: ownerAlive || childAlive };
}

export function listWorkspaceLeases() {
  const directory = path.join(os.tmpdir(), "vision-engine-workspace-leases");
  if (!fs.existsSync(directory)) return [];
  const records = [];
  for (const name of fs.readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
    try { records.push(readLease(path.join(directory, name))); }
    catch (error) { if (error.code !== "ENOENT") throw new Error("실행 잠금 목록에 확인할 수 없는 기록이 있습니다."); }
  }
  return records;
}

/** 시간 경과가 아니라 실제 소유 프로세스 종료와 토큰 일치로만 복구한다. */
export function recoverWorkspaceLease(workdir, expectedToken, { externalStopped = false } = {}) {
  const root = canonicalWorkdir(workdir);
  const identity = process.platform === "win32" ? root.toLowerCase() : root;
  const file = path.join(os.tmpdir(), "vision-engine-workspace-leases", `${digest(identity)}.json`);
  if (!fs.existsSync(file)) return;
  const guard = `${file}.recovery`;
  const fd = fs.openSync(guard, "wx");
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid }));
    const record = readLease(file);
    if (record.externalPending && !(externalStopped === true && ["legacy-mcp", "manual-mcp"].includes(record.owner?.type))) throw new Error("외부 도구 종료를 확인해야 합니다. 서버 종료만으로 잠금을 복구하지 않습니다.");
    if (!expectedToken || record.token !== expectedToken || processIsAlive(record.pid) || record.childPid !== undefined && processIsAlive(record.childPid)) throw new Error("실행 소유자·자식 프로세스 종료·잠금 토큰을 확인할 수 없어 복구하지 않았습니다.");
    filesystemUpdate(() => fs.unlinkSync(file));
    clearStates(file, expectedToken);
  } finally { fs.closeSync(fd); filesystemUpdate(() => fs.unlinkSync(guard)); }
}
