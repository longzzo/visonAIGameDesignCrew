export const fileGroups = ["이미지", "모델·애니메이션", "이펙트·재질", "글꼴·영상", "사운드", "코드", "데이터", "씬·프리팹", "기타"] as const;
type Group = typeof fileGroups[number];
export const artGroups: readonly Group[] = fileGroups.slice(0, 4);

const types: Record<Group, string> = {
  이미지: "png jpg jpeg tga bmp tif tiff psd psb exr hdr gif webp svg dds spriteatlas spriteatlasv2",
  "모델·애니메이션": "fbx obj gltf glb blend dae 3ds abc anim controller overridecontroller mask",
  "이펙트·재질": "vfx vfxoperator vfxblock shader shadergraph shadersubgraph mat rendertexture hlsl cginc compute",
  "글꼴·영상": "ttf otf mp4 mov webm ogv",
  사운드: "wav mp3 ogg aif aiff flac mixer",
  코드: "cs dll asmdef asmref",
  데이터: "json xml csv tsv yaml yml txt",
  "씬·프리팹": "unity prefab",
  기타: "",
};
const lookup = new Map(fileGroups.flatMap(group => types[group].split(" ").map(ext => [ext, group] as const)));
export function packedGroup(path: string): Group {
  return lookup.get(/\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? "") ?? "기타";
}

export function packedSummary(rows: readonly {path: string}[]) {
  const counts = new Map<Group, number>();
  for (const row of rows) {
    const group = packedGroup(row.path);
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  return fileGroups.filter(group => counts.has(group)).map(group => group + " " + counts.get(group) + "개").join(" · ");
}

export const packedHint = "확장자로 분류합니다. 씬·프리팹, 코드와 기타(.asset 등)에도 시각 요소가 있을 수 있습니다. 출시 검토는 전체 파일을 대상으로 합니다.";
