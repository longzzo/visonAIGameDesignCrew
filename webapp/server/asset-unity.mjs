import { publishNewDirectory } from "./publish-directory.mjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { readAsset, recordAssetTransfer, recordPrefabTarget } from "./asset-store.mjs";
import { digest } from "./goal-workspace.mjs";
import { acquireWorkspaceLease } from "./workspace-lease.mjs";
import { objMaterialLibraries } from "../shared/obj-materials.mjs";

const fail = message => { throw new Error(message); };
function directory(value, optional = false) {
  if (typeof value !== "string" || !path.isAbsolute(value)) fail("Unity 프로젝트의 절대 경로를 입력하세요.");
  const absolute = path.resolve(value); let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try { const stat = fs.lstatSync(current); if (!stat.isDirectory() || stat.isSymbolicLink()) fail("Unity 대상 경로에 연결·일반 파일이 있습니다."); }
    catch (error) { if (optional && error.code === "ENOENT") return null; throw error; }
  }
  return fs.realpathSync.native(absolute);
}
function bytes(file, limit) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > limit) fail("Unity 대상 파일의 형식·크기가 올바르지 않습니다.");
  return fs.readFileSync(file);
}
function prepare(project, id, revision, workdir, includeMesh = false) {
  const record = readAsset(project, id);
  if (record.revision !== revision || record.status !== "approved") fail("현재 승인된 시안을 다시 확인하세요.");
  const selected = record.candidates.find(image => image.id === record.approval.candidateId);
  const boundary = record.history.findLastIndex(event => event.action === "restored_requires_review");
  const mesh = includeMesh && record.editableSources?.find(source => source.candidateId === selected.id && /\.obj$/i.test(source.name));
  const decision = includeMesh && record.history.slice(boundary + 1).findLast(event => event.action === "mesh_review" && event.candidateId === selected.id);
  if (includeMesh && (!mesh || decision?.decision !== "approved" || decision.meshHash !== mesh.sha256)) fail("현재 시안의 OBJ 승인 기록을 확인하세요.");
  const root = directory(workdir);
  directory(path.join(root, "Assets")); directory(path.join(root, "ProjectSettings"));
  const version = bytes(path.join(root, "ProjectSettings/ProjectVersion.txt"), 4096).toString("utf8");
  if (!/^m_EditorVersion: [\d.]+[abfp]\d+/m.test(version)) fail("Unity 프로젝트 버전 파일을 확인하세요.");
  const relative = `Assets/VisionEngineGenerated/${record.id}-${selected.raster.sha256.slice(0, 12)}` + (mesh ? `-mesh-${mesh.sha256.slice(0, 12)}-${decision.at}` : "");
  const destination = path.join(root, relative);
  const imageName = `image.${record.spec.format === "jpeg" ? "jpg" : "png"}`;
  // 같은 대상에 이전에 전송한 승인본을 다시 선택해도 원래 Unity 매니페스트를 유지한다.
  const alreadyTransferred = record.transfers?.find(item =>
    item.workdir === root && item.imagePath === relative + "/" + imageName && item.sha256 === selected.raster.sha256);
  const initialApproval = alreadyTransferred && record.history.slice(boundary + 1).find(event =>
    event.action === "approval_superseded" && event.approval?.candidateId === selected.id
      && event.approval.at <= alreadyTransferred.at && event.at >= alreadyTransferred.at)?.approval;
  const manifest = JSON.stringify({ schemaVersion: 1, assetId: id, sourceProject: project, spec: record.spec, specHash: record.specHash,
    sha256: selected.raster.sha256, provenance: selected.provenance, approval: initialApproval || record.approval, image: imageName,
    ...(mesh && { mesh: { file: "model.obj", originalName: mesh.name, sha256: mesh.sha256, decision } }) }, null, 2);
  const files = [{ name: imageName, data: Buffer.from(selected.base64, "base64") }, { name: "vision-engine-asset.json", data: Buffer.from(manifest) }];
  if (mesh) files.push({ name: "model.obj", data: Buffer.from(mesh.base64, "base64") });
  const existing = directory(destination, true) !== null;
  if (existing) {
    for (const file of files) {
      const relativeFile = relative + "/" + file.name;
      let actual;
      try { actual = bytes(path.join(destination, file.name), 4 * 1024 * 1024); }
      catch (error) {
        if (error.code === "ENOENT") fail(`전송 파일이 없습니다. Unity 프로젝트에서 ${relativeFile} 경로를 확인하세요.`);
        throw error;
      }
      if (digest(actual) !== digest(file.data)) {
        fail(`승인 당시 내용과 다른 파일입니다: ${relativeFile}. 변경 내역을 확인하세요. 기존 파일을 덮어쓰지 않습니다.`);
      }
    }
    const allowed = new Set(files.flatMap(file => [file.name, `${file.name}.meta`]));
    if (fs.readdirSync(destination).some(name => !allowed.has(name))) fail("대상 폴더에 다른 파일이 있습니다. 덮어쓰지 않습니다.");
    for (const name of fs.readdirSync(destination).filter(name => name.endsWith(".meta"))) bytes(path.join(destination, name), 128 * 1024);
  } else {
    try { fs.lstatSync(`${destination}.meta`); fail("기존 Unity 메타 파일이 있어 새 경로로 가져올 수 없습니다."); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  const preview = { workdir: root, unityVersion: version.trim(), destination: relative, imagePath: `${relative}/${imageName}`,
    files: files.map(file => ({ name: file.name, sha256: digest(file.data), bytes: file.data.length })), existing,
    licenseStatus: record.approval.licenseStatus, specHash: record.specHash, revision, assetId: id };
  return { record, root, destination, files, preview: { ...preview, previewHash: digest(JSON.stringify(preview)) } };
}
function coplayDeclaration(root) {
  try {
    const packages = directory(path.join(root, "Packages"));
    const manifest = JSON.parse(bytes(path.join(packages, "manifest.json"), 1024 * 1024).toString("utf8").replace(/^\uFEFF/, ""));
    const deps = manifest?.dependencies;
    if (!deps || typeof deps !== "object" || Array.isArray(deps)) return "unknown";
    if (!Object.hasOwn(deps, "com.coplaydev.unity-mcp")) return "unlisted";
    return typeof deps["com.coplaydev.unity-mcp"] === "string" && deps["com.coplaydev.unity-mcp"].trim() ? "declared" : "unknown";
  } catch { return "unknown"; }
}

export function previewAssetTransfer(project, id, revision, workdir, includeMesh = false) {
  const { preview, files } = prepare(project, id, revision, workdir, includeMesh);
  const mesh = files.find(file => file.name === "model.obj");
  return { ...preview, ...(mesh && { materialLibraries: objMaterialLibraries(mesh.data.toString("utf8")) }),
    coplayDeclaration: coplayDeclaration(preview.workdir) };
}

export function inspectTransferredAsset(project, id, revision, workdir) {
  const prepared = prepare(project, id, revision, workdir);
  const { record, preview, destination } = prepared;
  if (!preview.existing || !record.transfers?.some(item => item.imagePath === preview.imagePath && item.workdir === preview.workdir && item.sha256 === preview.files[0].sha256)) fail("먼저 승인 원본을 Unity 폴더로 가져오고 기록을 저장하세요.");
  const metadata = inspectUnityMeta(path.join(destination, preview.files[0].name + ".meta"), "이미지");
  return { ...preview, sourceWidth: record.spec.width, sourceHeight: record.spec.height, ...metadata };
}

function inspectUnityMeta(file, label) {
  let meta;
  try { meta = bytes(file, 128 * 1024); }
  catch (error) {
    if (error.code === "ENOENT") fail(`${label}의 .meta 파일이 없습니다. Unity에서 프로젝트를 열고 가져오기가 끝난 뒤 다시 확인하세요.`);
    throw error;
  }
  const guidLines = meta.toString("utf8").split(/\r?\n/).filter(line => line.startsWith("guid:"));
  const guid = guidLines.length === 1 && /^guid: ([a-f0-9]{32})$/.exec(guidLines[0])?.[1];
  if (!guid || /^0+$/.test(guid)) fail(`${label} .meta에서 유효한 Unity GUID 하나를 확인할 수 없습니다. Unity에서 가져오기 상태를 확인하세요.`);
  return { metaHash: digest(meta), guid };
}

/** 새 폴더만 게시한다. Unity의 로딩·장면 적용 성공과 파일 보존을 구분한다. */
export function transferAssetToUnity(project, id, revision, input) {
  if (input?.confirmed !== true) fail("Unity 대상 경로·라이선스 상태를 확인하고 가져오기에 동의하세요.");
  const includeMesh = input.includeMesh === true;
  const initial = prepare(project, id, revision, input.workdir, includeMesh);
  const lease = acquireWorkspaceLease(initial.root, { action: "asset-import", project, assetId: id });
  try {
    const { root, destination, files, preview } = prepare(project, id, revision, input.workdir, includeMesh);
    if (preview.previewHash !== input.previewHash) fail("가져오기 미리보기 이후 대상 또는 승인 상태가 바뀌었습니다. 다시 확인하세요.");
    if (!preview.existing) {
      const parent = path.dirname(destination);
      if (!directory(parent, true)) fs.mkdirSync(parent);
      directory(parent);
      // 점으로 시작하는 준비 폴더는 Unity가 가져오지 않는다. 중단된 폴더는 자동 삭제하지 않는다.
      const staging = path.join(parent, `.ve-stage-${crypto.randomUUID()}`); fs.mkdirSync(staging);
      for (const file of files) {
        const fd = fs.openSync(path.join(staging, file.name), "wx");
        try { fs.writeFileSync(fd, file.data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      directory(path.join(root, "Assets")); directory(parent);
      if (directory(destination, true)) fail("가져오기 도중 대상 폴더가 생겼습니다. 준비 파일은 별도 폴더에 보존했습니다.");
      publishNewDirectory(staging, destination);
    }
    const checked = prepare(project, id, revision, input.workdir, includeMesh);
    const transfer = { at: Date.now(), candidateId: checked.record.approval.candidateId, workdir: checked.root, imagePath: preview.imagePath, sha256: preview.files[0].sha256,
      ...(includeMesh && { meshPath: preview.destination + "/model.obj", meshSha256: preview.files.find(file => file.name === "model.obj").sha256 }),
      manifestHash: preview.files[1].sha256, unityVersion: preview.unityVersion, status: "files_copied", unityVerified: false };
    return { record: recordAssetTransfer(project, id, revision, transfer), transfer, reused: preview.existing };
  } finally { lease.release(); }
}

function transferredMesh(project, id, revision, workdir) {
  const prepared = prepare(project, id, revision, workdir, true);
  const meshPath = prepared.preview.destination + "/model.obj";
  const meshHash = prepared.preview.files.find(file => file.name === "model.obj").sha256;
  if (!prepared.preview.existing || !prepared.record.transfers?.some(item =>
    item.workdir === prepared.root && item.meshPath === meshPath && item.meshSha256 === meshHash))
    fail("승인한 OBJ를 이 Unity 프로젝트로 먼저 가져오세요.");
  return { root: prepared.root, meshPath, meshHash };
}

export function inspectTransferredMesh(project, id, revision, workdir) {
  const { root, meshPath, meshHash } = transferredMesh(project, id, revision, workdir);
  const metadata = inspectUnityMeta(path.join(root, meshPath + ".meta"), "OBJ");
  return { workdir: root, meshPath, sha256: meshHash, ...metadata };
}

function assetPath(root, relative) {
  if (typeof relative !== "string" || relative.split("/")[0] !== "Assets" ||
      relative.split("/").some(part => !part || part === "." || part.endsWith(".") || part.endsWith(" ") || /[\\:\x00-\x1f]/.test(part)))
    fail("Assets 아래의 폴더나 프리팹을 선택하세요.");
  return path.join(root, ...relative.split("/"));
}

export async function browsePrefabTargets(project, id, revision, input) {
  const { root } = transferredMesh(project, id, revision, input.workdir);
  const folder = input.folder ?? "Assets";
  const entries = await fs.promises.readdir(directory(assetPath(root, folder)), { withFileTypes: true });
  const visible = entries.filter(entry => !entry.isSymbolicLink() && !entry.name.startsWith("."));
  return { folder, folders: visible.filter(entry => entry.isDirectory()).map(entry => entry.name).sort(),
    prefabs: visible.filter(entry => entry.isFile() && /\.prefab$/i.test(entry.name)).map(entry => entry.name).sort() };
}

export function selectPrefabTarget(project, id, revision, input) {
  const { root, meshPath, meshHash } = transferredMesh(project, id, revision, input.workdir);
  const relative = input.prefabPath;
  const full = assetPath(root, relative);
  if (!/\.prefab$/i.test(relative)) fail("프리팹 파일을 선택하세요.");
  directory(path.dirname(full));
  const guid = /^guid: ([a-f0-9]{32})\r?$/m.exec(bytes(full + ".meta", 131072).toString("utf8"))?.[1];
  if (!guid) fail("Unity에서 프리팹을 가져온 뒤 다시 선택하세요.");
  return recordPrefabTarget(project, id, revision, { workdir: root, prefabPath: relative, guid,
    prefabHash: digest(bytes(full, 32 * 1024 * 1024)), meshPath, meshHash });
}

export function inspectPrefabTarget(project, id, revision, workdir, restore = false) {
  const record = readAsset(project, id);
  if (record.revision !== revision) fail("대장 상태를 다시 읽으세요.");
  const target = record.prefabTarget;
  const root = directory(workdir);
  if (!target || target.workdir !== root) fail("저장된 프리팹의 Unity 프로젝트를 선택하세요.");
  if (restore) {
    const boundary = record.history.findLastIndex(event => event.action === "restored_requires_review");
    const prepared = record.history.slice(boundary + 1).findLast(event => event.action === "unity_prefab_prepared");
    if (!["applied", "prepared"].includes(target.stage) || !prepared ||
        ["candidateId", "workdir", "prefabPath", "guid", "meshPath", "meshHash", "original", "next", "exactRestore", "prefabHash"]
          .some(key => prepared[key] !== target[key])) fail("이 대장에서 기록한 원복 대상이 없습니다.");
    if (!record.transfers?.some(entry => entry.workdir === root && entry.meshPath === target.meshPath && entry.meshSha256 === target.meshHash))
      fail("이전 OBJ 전송 기록이 없습니다.");
    const obj = assetPath(root, target.meshPath);
    directory(path.dirname(obj));
    if (digest(bytes(obj, 4 * 1024 * 1024)) !== target.meshHash) fail("이전 OBJ 파일이 변경되었습니다.");
  } else {
    const mesh = transferredMesh(project, id, revision, root);
    if (target.candidateId !== record.approval.candidateId || target.meshHash !== mesh.meshHash || target.meshPath !== mesh.meshPath)
      fail("이 프로젝트와 승인 OBJ에 맞는 프리팹을 다시 선택하세요.");
  }
  const full = assetPath(root, target.prefabPath);
  directory(path.dirname(full));
  if (!/\.prefab$/i.test(full) || !bytes(full + ".meta", 131072).toString("utf8").split(/\r?\n/).includes("guid: " + target.guid))
    fail("선택한 프리팹의 식별자가 변경되었습니다.");
  return { ...target, currentHash: digest(bytes(full, 32 * 1024 * 1024)) };
}
