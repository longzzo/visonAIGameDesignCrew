import { inspectPrefabTarget } from "./asset-unity.mjs";
import { checkpointPrefabSwap } from "./asset-store.mjs";
import { connectAssetEditor } from "./asset-unity-settings.mjs";
import { unityPayload } from "./goal-unity.mjs";

export function prefabSwapCode(t, operation) {
  const quote = JSON.stringify;
  return `var root = System.IO.Path.GetFullPath(UnityEngine.Application.dataPath + "/..");
if (!string.Equals(root, ${quote(t.workdir)}, System.StringComparison.OrdinalIgnoreCase) ||
    UnityEditor.EditorApplication.isPlayingOrWillChangePlaymode || UnityEditor.EditorApplication.isCompiling ||
    UnityEditor.EditorApplication.isUpdating || UnityEditor.SceneManagement.PrefabStageUtility.GetCurrentPrefabStage() != null)
    throw new System.Exception("프로젝트 또는 프리팹 편집 상태를 확인하세요.");
var prefab = UnityEditor.AssetDatabase.GUIDToAssetPath(${quote(t.guid)});
var obj = ${quote(t.meshPath)};
if (prefab != ${quote(t.prefabPath)}) throw new System.Exception("프리팹 경로가 변경되었습니다.");
System.Func<string,string> hash = name => {
    using (var sha = System.Security.Cryptography.SHA256.Create())
        return System.BitConverter.ToString(sha.ComputeHash(System.IO.File.ReadAllBytes(System.IO.Path.Combine(root,name)))).Replace("-","").ToLowerInvariant();
};
if (hash(prefab) != ${quote(t.currentHash)} || hash(obj) != ${quote(t.meshHash)})
    throw new System.Exception("파일이 변경되었습니다. 다시 확인하세요.");
var imported = System.Linq.Enumerable.ToArray(System.Linq.Enumerable.OfType<UnityEngine.Mesh>(UnityEditor.AssetDatabase.LoadAllAssetsAtPath(obj)));
if (imported.Length != 1) throw new System.Exception("OBJ에 메시가 하나인 모델을 선택하세요.");
System.Func<UnityEngine.Mesh,string> identity = m => {
    string guid; long localId;
    if (m == null || !UnityEditor.AssetDatabase.TryGetGUIDAndLocalFileIdentifier(m, out guid, out localId))
        throw new System.Exception("기존 메시의 Unity 식별자를 읽을 수 없습니다.");
    return guid + "/" + localId.ToString(System.Globalization.CultureInfo.InvariantCulture);
};
var next = imported[0];
var nextId = identity(next);
var contents = UnityEditor.PrefabUtility.LoadPrefabContents(prefab);
try {
    var filters = contents.GetComponentsInChildren<UnityEngine.MeshFilter>(true);
    if (filters.Length != 1) throw new System.Exception("MeshFilter가 하나인 프리팹을 선택하세요.");
    var current = identity(filters[0].sharedMesh);
    ${operation === "inspect" ? 'return new { current = current, next = nextId };' : `
    var original = ${quote(t.original)};
    if (nextId != ${quote(t.next)} || (current != original && current != nextId))
        throw new System.Exception("메시 참조가 변경되었습니다.");
    var desired = ${operation === "restore" ? "original" : "nextId"};
    var baseline = ${quote(t.prefabHash)};
    if (desired != current) {
        if (hash(prefab) != ${quote(operation === "restore" ? t.appliedHash ?? t.prefabHash : t.prefabHash)})
            throw new System.Exception("프리팹 수정 사항을 먼저 검토하세요.");
        if (desired == original) {
            var previousPath = UnityEditor.AssetDatabase.GUIDToAssetPath(original.Split('/')[0]);
            next = System.Linq.Enumerable.Single(System.Linq.Enumerable.OfType<UnityEngine.Mesh>(UnityEditor.AssetDatabase.LoadAllAssetsAtPath(previousPath)), m => identity(m) == original);
        }
        ${t.exactRestore ? `var backupDir = System.IO.Path.Combine(root, "VisionEnginePrefabBackups");
        if (!System.Text.RegularExpressions.Regex.IsMatch(baseline, "^[a-f0-9]{64}$"))
            throw new System.Exception("원본 해시를 확인하세요.");
        var source = System.IO.Path.Combine(root,prefab);
        var backup = System.IO.Path.Combine(backupDir,baseline+".bytes");
        if (desired != original) System.IO.Directory.CreateDirectory(backupDir);
        if (!System.IO.Directory.Exists(backupDir) ||
            (System.IO.File.GetAttributes(backupDir) & System.IO.FileAttributes.ReparsePoint) != 0)
            throw new System.Exception("VisionEnginePrefabBackups 원본 폴더를 확인하세요.");
        if (desired != original && !System.IO.File.Exists(backup)) System.IO.File.Copy(source,backup,false);
        if (!System.IO.File.Exists(backup) ||
            (System.IO.File.GetAttributes(backup) & System.IO.FileAttributes.ReparsePoint) != 0 ||
            new System.IO.FileInfo(backup).Length > 33554432 || hash(backup) != baseline)
            throw new System.Exception("프리팹 원본 백업이 없거나 변경됐습니다.");
        if (desired == original) {
            var temp = System.IO.Path.Combine(backupDir,System.Guid.NewGuid().ToString("N")+".tmp");
            System.IO.File.Copy(backup,temp,false);
            if (hash(temp) != baseline || hash(prefab) != ${quote(t.currentHash)})
                throw new System.Exception("원복 직전 프리팹이 변경됐습니다.");
            var replaced = temp+".previous";
            System.IO.File.Replace(temp,source,replaced);
            UnityEditor.AssetDatabase.ImportAsset(prefab,UnityEditor.ImportAssetOptions.ForceUpdate | UnityEditor.ImportAssetOptions.ForceSynchronousImport);
            if (hash(replaced) != ${quote(t.currentHash)})
                throw new System.Exception("동시 수정본이 보관됐습니다. 확인하세요: "+replaced);
        } else` : ""}
        {
            if (hash(prefab) != ${quote(t.currentHash)}) throw new System.Exception("저장 직전 프리팹이 변경됐습니다.");
            filters[0].sharedMesh = next;
            if (!UnityEditor.PrefabUtility.SaveAsPrefabAsset(contents, prefab)) throw new System.Exception("프리팹 저장 실패");
        }
    }
    ${t.exactRestore && operation === "restore" ? 'if (hash(prefab) != baseline) throw new System.Exception("원복 파일이 원본과 다릅니다.");' : ""}
    var loaded = UnityEditor.AssetDatabase.LoadAssetAtPath<UnityEngine.GameObject>(prefab);
    var observed = identity(System.Linq.Enumerable.Single(loaded.GetComponentsInChildren<UnityEngine.MeshFilter>(true)).sharedMesh);
    if (observed != desired) throw new System.Exception("저장한 메시 참조 확인 실패");
    return new { observed = observed, prefabHash = hash(prefab) };`}
} finally { UnityEditor.PrefabUtility.UnloadPrefabContents(contents); }`;
}

async function execute(editor, target, action) {
  const result = await editor.call("unity-coplay", "execute_code", { action: "execute", code: prefabSwapCode(target, action), safety_checks: true });
  return unityPayload({ isError: result.isError, content: [{ type: "text", text: result.text }] })?.result;
}

export async function swapPrefab(project, id, revision, input, restore) {
  if (input.confirmed !== true) throw new Error("프리팹 변경을 확인하세요.");
  const inspect = () => inspectPrefabTarget(project, id, revision, input.workdir, restore);
  const editor = await connectAssetEditor(inspect(), project, id);
  try {
    let target = inspect();
    if (restore && !["applied", "prepared"].includes(target.stage)) throw new Error("원복할 메시 기록이 없습니다.");
    if (!restore && target.stage === "applied") throw new Error("이미 적용된 프리팹입니다.");
    if (!restore && target.stage !== "prepared") {
      if (target.currentHash !== target.prefabHash) throw new Error("프리팹이 변경되었습니다. 대상을 다시 선택하세요.");
      const refs = await execute(editor, target, "inspect");
      const valid = value => typeof value === "string" && /^[a-f0-9]{32}\/-?\d+$/.test(value);
      if (!valid(refs?.current) || !valid(refs.next) || refs.current === refs.next) throw new Error("원복할 기존 메시와 다른 OBJ를 선택하세요.");
      const saved = checkpointPrefabSwap(project, id, revision, { stage: "prepared", original: refs.current, next: refs.next, exactRestore: true });
      revision = saved.revision;
      target = inspect();
    }
    const result = await execute(editor, target, restore ? "restore" : "apply");
    if (restore && target.exactRestore && result?.prefabHash !== target.prefabHash)
      throw new Error("프리팹 원본 전체가 복원되지 않았습니다. 백업과 현재 파일을 확인하세요.");
    if (result?.observed !== (restore ? target.original : target.next) || result.prefabHash !== inspect().currentHash)
      throw new Error("Unity 응답과 디스크의 프리팹을 다시 확인하세요.");
    const change = restore ? { stage: "restored", prefabHash: result.prefabHash } : { stage: "applied", appliedHash: result.prefabHash };
    return checkpointPrefabSwap(project, id, revision, change, { source: "unity-coplay", observed: result.observed, diskHash: result.prefabHash });
  } finally { editor.release(); }
}
