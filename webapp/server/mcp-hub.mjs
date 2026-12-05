// MCP 허브 — config/mcp.json에 등록된 stdio MCP 서버를 spawn·연결하고
// 도구 목록·실행을 제공한다. 웹(vite 미들웨어)과 데스크톱(Electron) 양쪽에서 재사용.
// v2.1 "서버 모듈 추출"의 첫 조각 — 서버 로직을 vite.config.ts에서 분리하기 시작한다.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = process.env.VE_REPO_ROOT ? path.resolve(process.env.VE_REPO_ROOT) : path.resolve(__dirname, "..", "..");
const DATA_ROOT = process.env.VE_DATA_ROOT ? path.resolve(process.env.VE_DATA_ROOT) : REPO;
const MCP_CONFIG = process.env.VE_MCP_CONFIG ? path.resolve(process.env.VE_MCP_CONFIG) : path.join(REPO, "config", "mcp.json");
const UNITY_CONFIG = path.join(DATA_ROOT, "config", "unity.local.json"); // 사용자별, gitignore
const PROJECTS_DIR = path.join(DATA_ROOT, "workspace", "projects");

/** id → { def, status, client, transport, tools, error } */
const conns = new Map();
const sessionLocks = new Map();
const activeCalls = new Map();
let started = false;
let starting = null;

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(MCP_CONFIG, "utf-8"));
  } catch {
    return { servers: [] };
  }
}

/** 등록된 유니티 프로젝트 경로 (없으면 null) */
export function readUnityDir() {
  try {
    const d = JSON.parse(fs.readFileSync(UNITY_CONFIG, "utf-8"));
    return d.dir && fs.existsSync(d.dir) ? d.dir : d.dir || null;
  } catch {
    return process.env.VE_UNITY_DIR || null;
  }
}

/** 유니티 프로젝트 경로 저장 (빈 값이면 해제) */
export function setUnityDir(dir) {
  if (sessionLocks.size || activeCalls.size || starting) throw new Error("목표 검증·도구 실행 또는 연결 준비 중에는 Unity 연결 경로를 변경할 수 없습니다.");
  const d = String(dir ?? "").trim();
  fs.mkdirSync(path.dirname(UNITY_CONFIG), { recursive: true });
  let current = {};
  try { current = JSON.parse(fs.readFileSync(UNITY_CONFIG, "utf-8")); } catch { /* 새 설정 */ }
  fs.writeFileSync(UNITY_CONFIG, JSON.stringify({ ...current, dir: d }, null, 2), "utf-8");
  return { dir: d, exists: d ? fs.existsSync(d) : false };
}

/** 유니티 프로젝트가 등록되면 자동 합성되는 파일시스템 서버 def */
function unityServerDef() {
  const dir = readUnityDir();
  if (!dir) return null;
  return {
    id: "unity-project",
    label: "유니티 프로젝트 (등록됨)",
    enabled: true,
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", dir],
    synthesized: true,
  };
}

/** mcp.json 서버 + (등록 시) 합성 유니티 서버 */
function effectiveServers() {
  const cfg = readConfig();
  const list = [...(cfg.servers ?? [])];
  const u = unityServerDef();
  if (u && !list.some((s) => s.id === u.id)) list.push(u);
  return list;
}

/** {{KIT}}/{{PROJECT}}/{{REPO}}/{{UNITY}} 치환 */
function resolveArgs(args, ctx) {
  return (args ?? []).map((a) =>
    String(a)
      .replace(/\{\{KIT\}\}/g, ctx.kit)
      .replace(/\{\{PROJECT\}\}/g, ctx.project)
      .replace(/\{\{REPO\}\}/g, REPO)
      .replace(/\{\{UNITY\}\}/g, ctx.unity)
  );
}

function defaultKit() {
  // 가장 최근 수정된 프로젝트의 kit 폴더 (없으면 REPO)
  try {
    const dirs = fs
      .readdirSync(PROJECTS_DIR)
      .map((d) => ({ d, m: fs.statSync(path.join(PROJECTS_DIR, d)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    for (const { d } of dirs) {
      const kit = path.join(PROJECTS_DIR, d, "kit");
      if (fs.existsSync(kit)) return kit;
    }
  } catch {
    /* noop */
  }
  return REPO;
}

/**
 * 서버 정의의 도구 화이트/블랙리스트 검사.
 *
 * 서버를 통째로 켜거나 끄는 것밖에 없으면 "git은 diff만 보게 하고 commit은 막는다"가 불가능했다.
 * 목록과 호출 모두 차단 목록을 우선 적용한다. 잘못된 설정은 권한을 주지 않는다.
 */
function toolAllowed(def, name) {
  for (const list of [def?.toolsAllow,def?.toolsDeny]) {
    if (list !== undefined && (!Array.isArray(list) || !list.every(tool=>typeof tool==="string"))) return false;
  }
  return !def?.toolsDeny?.includes(name) && (!def?.toolsAllow || def.toolsAllow.includes(name));
}

async function connectOne(def, ctx) {
  const prev = conns.get(def.id);
  if (prev?.client) {
    try {
      await prev.client.close();
    } catch {
      /* noop */
    }
  }
  const rec = { def, status: "connecting", tools: [], error: null, client: null, resolvedArgs: resolveArgs(def.args, ctx) };
  conns.set(def.id, rec);
  let transport, client;
  try {
    transport = new StdioClientTransport({
      command: def.command,
      args: rec.resolvedArgs,
      env: { ...process.env, ...(def.env ?? {}) },
      stderr: "ignore",
    });
    client = new Client({ name: "vision-engine", version: "2.1.0" }, { capabilities: {} });
    await client.connect(transport);
    const { tools } = await client.listTools();
    rec.client = client;
    rec.transport = transport;
    rec.tools = (tools ?? [])
      .filter((t) => toolAllowed(def, t.name))
      .map((t) => ({
        name: t.name,
        description: t.description ?? "",
        inputSchema: t.inputSchema ?? { type: "object" },
      }));
    rec.hiddenTools = (tools ?? []).length - rec.tools.length;
    // argsFix의 {{…}}는 연결 시점에 실제 경로로 굳혀 둔다
    rec.argsFix = Object.fromEntries(
      Object.entries(def.argsFix ?? {}).map(([k, v]) => [k, resolveArgs([v], ctx)[0]])
    );
    rec.status = "ready";
  } catch (e) {
    try { await client?.close(); } catch { /* 연결 실패 후 정리 */ }
    try { await transport?.close(); } catch { /* 이미 닫힌 전송 */ }
    rec.client = null; rec.transport = null; rec.tools = [];
    rec.status = "error";
    rec.error = String(e?.message ?? e).slice(0, 300);
  }
  return rec;
}

/** 마지막으로 연결할 때 물려 있던 kit 경로 — 프로젝트가 바뀌었는지 판단용 */
let boundKit = null;

/** 지금 MCP 서버들이 물고 있는 프로젝트 폴더 (없으면 null) */
export function boundProject() {
  return boundKit ? path.basename(path.dirname(boundKit)) : null;
}

/**
 * 서버들이 **현재 프로젝트**를 물고 있게 보장한다.
 *
 * {{KIT}}/{{PROJECT}}는 startHub 시점에 "가장 최근 수정된 프로젝트"로 한 번 굳는다.
 * 그래서 UI에서 프로젝트를 바꿔도 MCP는 옛 프로젝트를 계속 읽는다 — 에이전트는
 * 그게 틀린 정본인 줄 모르고 인용한다. 작업 시작 전에 한 번씩 확인해 달라졌으면 재연결.
 */
export async function ensureCurrentProject() {
  const kit = defaultKit();
  if (!started || kit !== boundKit) return startHub();
  return null;
}

/** 등록된 enabled 서버 전체 (재)연결 */
export async function startHub() {
  if (sessionLocks.size || activeCalls.size) throw new Error("목표 검증·도구 실행 중에는 MCP 연결을 재시작할 수 없습니다.");
  if (starting) return starting;
  starting = connectConfiguredServers();
  try { return await starting; } finally { starting = null; }
}

async function connectConfiguredServers() {
  started = true;
  const cfg = readConfig();
  const servers = effectiveServers();
  const kit = defaultKit();
  boundKit = kit;
  // {{PROJECT}} = kit의 부모(= workspace/projects/<id>). kit이 REPO 폴백이면 그대로 REPO.
  const ctx = { kit, project: kit === REPO ? REPO : path.dirname(kit), unity: readUnityDir() || cfg.unityDir || REPO };
  const enabled = servers.filter((s) => s.enabled);
  const enabledIds = new Set(enabled.map(def => def.id));
  for (const [id, rec] of conns) if (!enabledIds.has(id)) {
    try { await rec.client?.close(); } catch { /* 종료된 연결 */ }
    try { await rec.transport?.close(); } catch { /* 종료된 전송 */ }
    conns.delete(id);
  }
  await Promise.all(enabled.map((def) => connectOne(def, ctx)));
  // 비활성 서버도 목록엔 노출 (UI에서 상태 표시)
  for (const def of servers) {
    if (!def.enabled && !conns.has(def.id)) {
      conns.set(def.id, { def, status: "disabled", tools: [], error: null, client: null });
    }
  }
  return statusList();
}

export function statusList() {
  const servers = effectiveServers();
  // 실제 종료는 startHub가 수행한다. 조회에서 핸들을 지우면 종료할 수 없게 된다.
  return servers.map((def) => {
    const rec = conns.get(def.id);
    return {
      id: def.id,
      label: def.label ?? def.id,
      enabled: !!def.enabled,
      status: !def.enabled ? "disabled" : rec?.status ?? "pending",
      error: rec?.error ?? null,
      tools: def.enabled ? rec?.tools ?? [] : [],
      hiddenTools: rec?.hiddenTools ?? 0,
    };
  });
}

/** 전체 도구 목록 (프로바이더 function-calling용) — ready 서버만 */
export function allTools() {
  const out = [];
  const definitions = effectiveServers();
  for (const rec of conns.values()) {
    const current = definitions.find(def => def.id === rec.def.id);
    if (rec.status !== "ready" || !current?.enabled || JSON.stringify(current) !== JSON.stringify(rec.def)) continue;
    for (const t of rec.tools) {
      out.push({ server: rec.def.id, name: t.name, description: t.description, inputSchema: t.inputSchema });
    }
  }
  return out;
}

/**
 * 특정 에이전트에게 허용된 서버 id 집합.
 *
 * ⚠️ 예전엔 assignments에 없는 에이전트가 **전체 허용**(fail-open)이었다.
 * 서버가 전부 disabled였을 땐 티가 안 났지만, filesystem을 켜는 순간
 * 배정에 없는 기획 에이전트(systems·balance·gameplay·uiux…)가 write_file·edit_file까지
 * 전부 받게 된다(실측 2026-08-12: serversForAgent("systems") → null = 전체 허용).
 * → assignments._default가 있으면 그것을 기본값으로 쓴다(fail-closed).
 */
export function serversForAgent(agentId) {
  const cfg = readConfig();
  const a = cfg.assignments && cfg.assignments[agentId];
  if (Array.isArray(a)) return new Set(a);
  const d = cfg.assignments && cfg.assignments._default;
  if (Array.isArray(d)) return new Set(d);
  return new Set(); // 배정 정보가 없으면 임의 도구 권한을 주지 않는다.
}

/** 에이전트별 도구 목록 — 배정·기본 배정이 모두 없으면 권한 없음. */
export function toolsForAgent(agentId) {
  const allow = serversForAgent(agentId);
  if (!allow) return allTools();
  return allTools().filter((t) => allow.has(t.server));
}

/** UI용 — 각 서버가 어느 에이전트에 배정됐는지 역맵 */
export function assignmentsByServer() {
  const cfg = readConfig();
  const map = {};
  for (const [agent, servers] of Object.entries(cfg.assignments ?? {})) {
    if (agent.startsWith("_") || !Array.isArray(servers)) continue;
    for (const s of servers) (map[s] ??= []).push(agent);
  }
  return map;
}

export async function callTool(server, name, args) {
  if (starting) throw new Error("MCP 연결 준비 중입니다.");
  if (sessionLocks.has(server)) throw new Error("이 MCP 연결은 다른 작업이 사용 중입니다.");
  const rec = conns.get(server);
  if (!rec || rec.status !== "ready" || !rec.client) throw new Error(`MCP 서버 미연결: ${server}`);
  const definition = effectiveServers().find(def => def.id === server);
  if (!definition?.enabled || JSON.stringify(definition) !== JSON.stringify(rec.def)) throw new Error("MCP 설정이 변경되거나 연결이 비활성화되었습니다. 재연결하세요.");
  // 목록에서 감춘 도구를 이름으로 직접 호출하는 것까지 막는다
  if (!toolAllowed(rec.def, name)) throw new Error(`이 서버에서 차단된 도구입니다: ${server}__${name}`);
  const { acquireMcpExecution } = await import("./mcp-execution.mjs");
  const session = await acquireMcpExecution([server], { type: "manual-mcp" });
  try { return await session.call(server, name, args); } finally { session.release(); }
}

/** 호스트 검증 전용 연결. 동일 세션의 대상 변경·일반 도구 호출을 차단한다. */
export function acquireServerSession(server, owner) {
  if (starting) throw new Error("MCP 연결 준비 중입니다. 연결이 완료된 후 다시 시도하세요.");
  const rec = conns.get(server);
  if (!rec || rec.status !== "ready" || !rec.client) throw new Error(`MCP 서버 미연결: ${server}. MCP 패널에서 기존 Unity 연결을 확인하세요.`);
  if (sessionLocks.has(server)) throw new Error("다른 작업이 MCP 연결을 사용 중입니다.");
  if (activeCalls.has(server)) throw new Error("이 MCP 연결에서 일반 도구가 실행 중입니다. 종료를 기다리세요.");
  const token = Symbol(owner);
  sessionLocks.set(server, token);
  const check = () => {
    const definition = effectiveServers().find(def => def.id === server);
    if (sessionLocks.get(server) !== token || conns.get(server) !== rec || !definition?.enabled || JSON.stringify(definition) !== JSON.stringify(rec.def)) throw new Error("검증 중 MCP 연결이 변경되었습니다.");
  };
  return {
    binding: { command: rec.def.command, args: [...(rec.resolvedArgs || [])], argsFix: { ...(rec.argsFix || {}) }, tools: rec.tools.map(tool => ({ ...tool })) },
    async resources() {
      check();
      const resources = []; let cursor;
      for (let i = 0; i < 20; i++) {
        const page = await rec.client.listResources(cursor ? { cursor } : {});
        resources.push(...page.resources); cursor = page.nextCursor;
        if (!cursor) return resources;
      }
      throw new Error("Unity 리소스 목록이 너무 큽니다.");
    },
    async read(uri) { check(); return rec.client.readResource({ uri }); },
    async call(name, args) {
      check();
      if (!rec.tools.some(tool => tool.name === name) || !toolAllowed(rec.def, name)) throw new Error(`Unity 검증 도구가 없습니다: ${name}`);
      activeCalls.set(server, (activeCalls.get(server) || 0) + 1);
      try { return await rec.client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 }); }
      finally { const count = activeCalls.get(server) - 1; if (count) activeCalls.set(server, count); else activeCalls.delete(server); }
    },
    release() { if (sessionLocks.get(server) === token) sessionLocks.delete(server); },
  };
}

export async function reconnect() {
  return startHub();
}

export function isStarted() {
  return started;
}
