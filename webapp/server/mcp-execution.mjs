import path from "node:path";
import { fileURLToPath } from "node:url";
import * as hub from "./mcp-hub.mjs";
import { canonicalWorkdir } from "./goal-workspace.mjs";
import { acquireWorkspaceLease, workspaceContains, listWorkspaceLeases, inspectWorkspaceLease, recoverWorkspaceLease, processIsAlive } from "./workspace-lease.mjs";

const REPO = process.env.VE_REPO_ROOT ? path.resolve(process.env.VE_REPO_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DATA_ROOT = path.resolve(process.env.VE_DATA_ROOT || REPO);
const retained = new Map();
const same = (a, b) => workspaceContains(a, b) && workspaceContains(b, a);
function fixedBinding(paths, kind) {
  const roots = paths.map(canonicalWorkdir);
  return { roots, kind, check: async () => {
    if (paths.some((value, index) => !same(canonicalWorkdir(value), roots[index]))) throw new Error("MCP 대상 폴더의 실제 경로가 변경되었습니다.");
  } };
}
function payload(response) {
  if (response?.isError) throw new Error("Unity 프로젝트 조회에 실패했습니다.");
  let value = response?.structuredContent;
  if (!value) {
    const text = (response?.contents || response?.content || []).filter(item => typeof item.text === "string").map(item => item.text).join("\n");
    try { value = JSON.parse(text); } catch { throw new Error("Unity 프로젝트 응답을 확인할 수 없습니다."); }
  }
  if (value?.result && typeof value.result === "object" && "success" in value.result) value = value.result;
  if (value?.success !== true || !value.data?.projectRoot) throw new Error("Unity의 실제 프로젝트 경로를 확인할 수 없습니다.");
  return canonicalWorkdir(value.data.projectRoot);
}

async function bindingFor(server, session) {
  const { args, argsFix } = session.binding;
  const filesystem = args.findIndex(value => /^@modelcontextprotocol\/server-filesystem(?:@[^/]+)?$/.test(value));
  if (filesystem !== -1) {
    const roots = args.slice(filesystem + 1);
    if (!roots.length || roots.some(root => !path.isAbsolute(root))) throw new Error("파일시스템 MCP의 허용 폴더를 확인하세요.");
    return fixedBinding(roots, "filesystem");
  }
  if (args.length === 2 && same(path.resolve(args[0]), path.join(REPO, "webapp/server/mcp-canon.mjs"))) {
    return fixedBinding([args[1]], "canon");
  }
  if (args.includes("mcp-server-git") && typeof argsFix.repo_path === "string") {
    return fixedBinding([argsFix.repo_path], "git");
  }
  if (server === "unity-coplay") {
    const resources = await session.resources();
    const uri = resources.find(resource => resource.name === "project_info")?.uri;
    if (!uri) throw new Error("Coplay 프로젝트 정보 리소스가 없습니다.");
    const root = payload(await session.read(uri));
    return { roots: [root], kind: "coplay", check: async () => {
      if (!same(payload(await session.read(uri)), root)) throw new Error("MCP의 실제 Unity 프로젝트가 실행 중 변경되었습니다.");
    } };
  }
  throw new Error(`${server}: 실제 대상 폴더를 검증할 수 없는 MCP입니다. 지원되는 파일시스템·고정 Git·Coplay 연결을 사용하세요.`);
}

/** 모든 연결을 먼저 점유하고 실제 대상 폴더를 잠근 뒤 한 작업의 전체 모델 왕복 동안 유지한다. */
export async function acquireMcpExecution(servers, owner) {
  const sessions = new Map(), bindings = new Map(), leases = [];
  let released = false, uncertain = false, busy = false;
  const release = () => {
    if (released) return;
    if (busy) throw new Error("MCP 도구가 실행 중이어서 연결을 해제할 수 없습니다.");
    released = true;
    try {
      if (!uncertain) for (const lease of leases.slice().reverse()) lease.release();
      else for (const lease of leases) retained.set(lease.token, lease);
    }
    finally { for (const session of sessions.values()) session.release(); }
  };
  try {
    for (const server of [...new Set(servers)].sort()) sessions.set(server, hub.acquireServerSession(server, "일반 MCP 작업"));
    for (const [server, session] of sessions) bindings.set(server, await bindingFor(server, session));
    const roots = [...bindings.values()].flatMap(binding => binding.roots);
    const minimal = roots.filter((root, index) => !roots.some((other, otherIndex) => otherIndex !== index && workspaceContains(other, root) && (!same(other, root) || otherIndex < index)));
    for (const root of minimal.sort()) leases.push(acquireWorkspaceLease(root, { ...owner, dataRoot: DATA_ROOT }));
  } catch (error) { release(); throw error; }
  return {
    roots: leases.map(lease => lease.workdir),
    async read(server, resourceName) {
      const session = sessions.get(server), binding = bindings.get(server);
      if (released || uncertain || busy || !session || !binding) throw new Error("MCP 리소스 조회 연결을 확인하세요.");
      busy = true;
      try {
        await binding.check?.();
        const resource = (await session.resources()).find(item => item.name === resourceName);
        if (!resource) throw new Error(`MCP 리소스가 없습니다: ${resourceName}`);
        const result = await session.read(resource.uri);
        await binding.check?.();
        return result;
      } finally { busy = false; }
    },
    tools: [...sessions].flatMap(([server, session]) => session.binding.tools.map(tool => ({ server, ...tool }))),
    async call(server, name, args) {
      if (released || uncertain || busy) throw Object.assign(new Error("MCP 실행이 종료됐거나 외부 작업 확인이 필요합니다."), { fatalMcp: true });
      const session = sessions.get(server), binding = bindings.get(server);
      if (!session || !session.binding.tools.some(tool => tool.name === name)) throw new Error("이 작업에 배정되지 않은 MCP 도구입니다.");
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("MCP 도구 인자는 JSON 객체여야 합니다.");
      // 대상 변경·중첩 호출과 별도 종료 추적이 필요한 비동기 작업은 목표 실행기가 담당한다.
      if (binding.kind === "coplay" && ["set_active_instance", "batch_execute", "execute_custom_tool", "run_tests", "refresh_unity"].includes(name)) throw new Error("이 도구는 대상·비동기 작업을 추적하는 목표 실행 경로에서 사용하세요.");
      if (binding.kind === "coplay" && ("unity_instance" in args || "instance_id" in args)) throw new Error("작업 도중 Unity 인스턴스를 바꿀 수 없습니다.");
      const fixed = { ...args, ...session.binding.argsFix };
      busy = true;
      try {
        await binding.check?.();
        uncertain = true;
        for (const lease of leases) lease.externalPending({ server, tool: name });
        // 이 시점부터 응답을 확인하기 전까지 서버가 종료돼도 잠금을 복구할 수 없다.
        const result = await session.call(name, fixed);
        if (!result || !Array.isArray(result.content)) throw new Error("MCP 도구 결과 형식을 확인할 수 없습니다.");
        await binding.check?.();
        for (const lease of leases) lease.externalPending(null);
        uncertain = false;
        const text = (result?.content || []).map(item => item.type === "text" ? item.text : `[${item.type}]`).join("\n");
        return { isError: !!result?.isError, text: text.slice(0, 20000) };
      } catch (error) {
        if (uncertain) throw Object.assign(new Error(`MCP 응답·외부 작업 종료를 확인하지 못했습니다. 실행을 중지하고 대상 폴더 잠금을 보존했습니다: ${leases.map(lease => lease.workdir).join(", ")}`), { fatalMcp: true, cause: error });
        throw Object.assign(error, { fatalMcp: true });
      } finally { busy = false; }
    },
    release,
  };
}

function owned(record) {
  return ["legacy-mcp", "manual-mcp", "asset-unity"].includes(record?.owner?.type) && record.owner.dataRoot === DATA_ROOT;
}
export function listMcpRecovery() {
  return listWorkspaceLeases().filter(record => owned(record) && record.externalPending).map(record => ({
    workdir: record.workdir, token: record.token, server: record.externalPending.server, tool: record.externalPending.tool,
    startedAt: record.externalPending.at, ownerAlive: processIsAlive(record.pid),
    canRecover: (record.pid === process.pid && retained.has(record.token) || !processIsAlive(record.pid)) && (!record.childPid || !processIsAlive(record.childPid)),
  }));
}
export function recoverMcpExecution({ workdir, token, externalStopped }) {
  if (externalStopped !== true) throw new Error("MCP 서버·Unity에서 해당 외부 작업이 끝났는지 직접 확인해야 합니다.");
  const record = inspectWorkspaceLease(workdir);
  if (!owned(record) || record.token !== token || !record.externalPending) throw new Error("복구 대상 또는 실행 잠금이 변경되었습니다. 새로고침하세요.");
  if (record.pid === process.pid) {
    const lease = retained.get(token);
    if (!lease || !same(lease.workdir, record.workdir) || record.childAlive) throw new Error("실행 중인 MCP 작업은 복구할 수 없습니다.");
    lease.externalPending(null); lease.release(); retained.delete(token);
  } else recoverWorkspaceLease(record.workdir, token, { externalStopped: true });
  return { recovered: true };
}
