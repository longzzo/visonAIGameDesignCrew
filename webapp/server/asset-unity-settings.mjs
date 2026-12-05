import crypto from "node:crypto";
import { inspectTransferredAsset } from "./asset-unity.mjs";
import { recordAssetUnitySettings } from "./asset-store.mjs";
import { acquireMcpExecution } from "./mcp-execution.mjs";
import { unityPayload } from "./goal-unity.mjs";
import { digest } from "./goal-workspace.mjs";
import { workspaceContains } from "./workspace-lease.mjs";

export function assetImportProfile(name, pixelsPerUnit = 100) {
  if (!["ui", "pixel", "texture"].includes(name)) throw new Error("UI Sprite·도트 Sprite·일반 Texture 중 하나를 선택하세요.");
  const sprite = name !== "texture";
  if (!Number.isSafeInteger(pixelsPerUnit) || pixelsPerUnit < 1 || pixelsPerUnit > 8192) throw new Error("픽셀/유닛은 1~8192 사이의 정수로 입력하세요.");
  return { name, textureType: sprite ? "Sprite" : "Default", spriteImportMode: sprite ? "Single" : "None", spritePixelsPerUnit: sprite ? pixelsPerUnit : 100,
    filterMode: name === "pixel" ? "Point" : "Bilinear", wrapMode: sprite ? "Clamp" : "Repeat", mipmapEnabled: !sprite,
    sRGBTexture: true, alphaIsTransparency: sprite, textureCompression: "Uncompressed", npotScale: "None", maxTextureSize: 8192, isReadable: false };
}

// 앱이 생성하는 고정 템플릿이다. 사용자/AI C#을 받지 않으며 승인한 이미지의 importer만 다룬다.
export function importerCode(file, profile, apply = false) {
  const q = value => JSON.stringify(value);
  return `var root = System.IO.Path.GetFullPath(UnityEngine.Application.dataPath + "/..");
if (!string.Equals(root, ${q(file.workdir)}, System.StringComparison.OrdinalIgnoreCase)) throw new System.Exception("Unity project changed");
if (UnityEditor.EditorApplication.isPlayingOrWillChangePlaymode || UnityEditor.EditorApplication.isCompiling || UnityEditor.EditorApplication.isUpdating) throw new System.Exception("Editor must be idle");
var relative = ${q(file.imagePath)};
var full = System.IO.Path.Combine(root, relative);
for (var part = new System.IO.FileInfo(full).Directory; part != null; part = part.Parent) {
  if ((part.Attributes & System.IO.FileAttributes.ReparsePoint) != 0) throw new System.Exception("Linked path blocked");
}
foreach (var target in new [] { full, full + ".meta" }) {
  if ((System.IO.File.GetAttributes(target) & System.IO.FileAttributes.ReparsePoint) != 0) throw new System.Exception("Linked file blocked");
}
string imageHash; string metaHash;
using (var hash = System.Security.Cryptography.SHA256.Create()) {
  imageHash = System.BitConverter.ToString(hash.ComputeHash(System.IO.File.ReadAllBytes(full))).Replace("-", "").ToLowerInvariant();
  metaHash = System.BitConverter.ToString(hash.ComputeHash(System.IO.File.ReadAllBytes(full + ".meta"))).Replace("-", "").ToLowerInvariant();
}
if (imageHash != ${q(file.files[0].sha256)} || metaHash != ${q(file.metaHash)}) throw new System.Exception("Asset changed after preview");
var importer = UnityEditor.AssetImporter.GetAtPath(relative) as UnityEditor.TextureImporter;
if (importer == null) throw new System.Exception("TextureImporter missing: import the copied file in Unity first");
${apply ? `importer.textureType = UnityEditor.TextureImporterType.${profile.textureType};
importer.spriteImportMode = UnityEditor.SpriteImportMode.${profile.spriteImportMode};
importer.spritePixelsPerUnit = ${profile.spritePixelsPerUnit};
importer.filterMode = UnityEngine.FilterMode.${profile.filterMode};
importer.wrapMode = UnityEngine.TextureWrapMode.${profile.wrapMode};
importer.mipmapEnabled = ${profile.mipmapEnabled};
importer.sRGBTexture = true;
importer.alphaIsTransparency = ${profile.alphaIsTransparency};
importer.textureCompression = UnityEditor.TextureImporterCompression.Uncompressed;
importer.npotScale = UnityEditor.TextureImporterNPOTScale.None;
importer.maxTextureSize = 8192;
importer.isReadable = false;
importer.SaveAndReimport();
importer = UnityEditor.AssetImporter.GetAtPath(relative) as UnityEditor.TextureImporter;` : ""}
var texture = UnityEditor.AssetDatabase.LoadAssetAtPath<UnityEngine.Texture2D>(relative);
var sprite = UnityEditor.AssetDatabase.LoadAssetAtPath<UnityEngine.Sprite>(relative);
return new { path = relative, guid = UnityEditor.AssetDatabase.AssetPathToGUID(relative),
  textureLoaded = texture != null && UnityEditor.AssetDatabase.GetAssetPath(texture) == relative,
  spriteLoaded = sprite != null && texture != null && sprite.texture == texture && UnityEditor.AssetDatabase.GetAssetPath(sprite) == relative,
  width = texture != null ? texture.width : 0, height = texture != null ? texture.height : 0,
  textureType = importer.textureType.ToString(), spriteImportMode = importer.spriteImportMode.ToString(), spritePixelsPerUnit = importer.spritePixelsPerUnit,
  filterMode = importer.filterMode.ToString(), wrapMode = importer.wrapMode.ToString(), mipmapEnabled = importer.mipmapEnabled,
  sRGBTexture = importer.sRGBTexture, alphaIsTransparency = importer.alphaIsTransparency, textureCompression = importer.textureCompression.ToString(), npotScale = importer.npotScale.ToString(), maxTextureSize = importer.maxTextureSize, isReadable = importer.isReadable };`;
}

function checkResult(value, file) {
  if (!value || value.path !== file.imagePath || value.guid !== file.guid || value.textureLoaded !== true) throw new Error("실제 Unity 이미지 로딩 결과가 없거나 경로·GUID가 다릅니다.");
  for (const key of ["textureType", "spriteImportMode", "filterMode", "wrapMode", "textureCompression", "npotScale"]) if (typeof value[key] !== "string") throw new Error("Unity 설정 결과가 누락되었습니다.");
  for (const key of ["mipmapEnabled", "sRGBTexture", "alphaIsTransparency", "spriteLoaded"]) if (typeof value[key] !== "boolean") throw new Error("Unity 설정 결과가 누락되었습니다.");
  if (![value.width, value.height].every(size => Number.isSafeInteger(size) && size > 0)) throw new Error("Unity에서 읽은 텍스처 크기를 확인할 수 없습니다.");
  if (!Number.isFinite(value.spritePixelsPerUnit)) throw new Error("Unity Sprite 단위 설정이 누락되었습니다.");
  return value;
}
export async function connectAssetEditor(file, project, id) {
  const execution = await acquireMcpExecution(["unity-coplay"], { type: "asset-unity", project, assetId: id });
  try {
    if (execution.roots.length !== 1 || !workspaceContains(execution.roots[0], file.workdir) || !workspaceContains(file.workdir, execution.roots[0])) throw new Error("연결된 Unity 프로젝트가 가져온 이미지 폴더와 다릅니다.");
    const state = unityPayload(await execution.read("unity-coplay", "editor_state"));
    if (state?.staleness?.is_stale !== false || state.compilation?.is_compiling !== false || state.tests?.is_running !== false || state.advice?.ready_for_tools !== true || state.editor?.play_mode?.is_playing !== false) throw new Error("Unity의 Play·컴파일·테스트를 마치고 준비 상태에서 다시 확인하세요.");
    if (!execution.tools.some(tool => tool.name === "execute_code")) throw new Error("Coplay execute_code 도구 연결이 필요합니다. 연결 설정을 확인하세요.");
    return execution;
  } catch (error) { execution.release(); throw error; }
}
async function inspect(execution, file, profile, apply) {
  const result = await execution.call("unity-coplay", "execute_code", { action: "execute", code: importerCode(file, profile, apply), safety_checks: true });
  const data = unityPayload({ isError: result.isError, content: [{ type: "text", text: result.text }] });
  return checkResult(data?.result, file);
}
export async function previewAssetUnitySettings(project, id, revision, input) {
  const profile = assetImportProfile(input?.profile, input?.pixelsPerUnit);
  const initial = inspectTransferredAsset(project, id, revision, input?.workdir);
  const execution = await connectAssetEditor(initial, project, id);
  try {
    const file = inspectTransferredAsset(project, id, revision, input.workdir);
    const current = await inspect(execution, file, profile, false);
    const checked = inspectTransferredAsset(project, id, revision, input.workdir);
    if (checked.metaHash !== file.metaHash) throw new Error("조회 중 Unity 메타 파일이 변경됐습니다. 다시 확인하세요.");
    const preview = { file, profile, current, revision };
    return { ...preview, previewHash: digest(JSON.stringify(preview)) };
  } finally { execution.release(); }
}
export async function applyAssetUnitySettings(project, id, revision, input) {
  if (input?.confirmed !== true) throw new Error("Unity 설정 변경과 재가져오기에 동의하세요.");
  const profile = assetImportProfile(input.profile, input.pixelsPerUnit), initial = inspectTransferredAsset(project, id, revision, input.workdir);
  const execution = await connectAssetEditor(initial, project, id);
  try {
    const file = inspectTransferredAsset(project, id, revision, input.workdir);
    const current = await inspect(execution, file, profile, false);
    if (digest(JSON.stringify({ file, profile, current, revision })) !== input.previewHash) throw new Error("미리보기 이후 이미지·메타·승인 상태가 바뀌었습니다. 다시 확인하세요.");
    const observed = await inspect(execution, file, profile, true);
    const after = inspectTransferredAsset(project, id, revision, input.workdir);
    if (after.guid !== file.guid) throw new Error("재가져오기 후 이미지 GUID가 변경됐습니다. 참조를 확인하고 다시 조회하세요.");
    for (const [key, value] of Object.entries(profile)) if (key !== "name" && observed[key] !== value) throw new Error(`Unity 적용값이 다릅니다: ${key}. 일부 설정은 변경됐을 수 있으므로 다시 조회하세요.`);
    if (profile.textureType === "Sprite" && observed.spriteLoaded !== true) throw new Error("Sprite가 실제로 로딩되지 않았습니다. 다시 조회하세요.");
    if (observed.width !== file.sourceWidth || observed.height !== file.sourceHeight) throw new Error("Unity 로딩 크기가 원본과 다릅니다. 플랫폼별 설정·프로젝트 후처리기를 확인하세요.");
    const evidence = { id: crypto.randomUUID(), at: Date.now(), workdir: file.workdir, imagePath: file.imagePath, sha256: file.files[0].sha256,
      sourceSize: { width: file.sourceWidth, height: file.sourceHeight }, beforeSize: { width: current.width, height: current.height },
      ...(current.spriteLoaded && current.spritePixelsPerUnit > 0 ? { beforePixelsPerUnit: current.spritePixelsPerUnit } : {}),
      beforeMetaHash: file.metaHash, metaHash: after.metaHash, profile, observed, source: "unity-coplay", status: "import_settings_verified", sceneApplied: false };
    return { record: recordAssetUnitySettings(project, id, revision, evidence), evidence };
  } finally { execution.release(); }
}
