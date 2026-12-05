import { useEffect, useRef, useState } from "react";
import { Box3, Group, Material, Mesh, MeshNormalMaterial, OrthographicCamera, Scene, Vector3, WebGLRenderer, DoubleSide } from "three";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import type { AssetEditableSource, AssetRecord } from "../../server/asset-store.mjs";
import { spreadsheetCsv } from "../lib/csv-export";
import { objMaterialLibraries } from "../../shared/obj-materials.mjs";
import { downloadBlob } from "../lib/reports";

export function AssetMeshPreview({ record, after, before }: {
  record: AssetRecord; after: AssetEditableSource; before?: AssetEditableSource;
}) {
  const endpoint = "/api/asset-pipeline?" + new URLSearchParams({ project: record.project, id: record.id });
  const canvas = useRef<HTMLCanvasElement>(null);
  const draw = useRef<(original: boolean, angle: number) => void>();
  const [original, setOriginal] = useState(false);
  const [angle, setAngle] = useState(0);
  const [status, setStatus] = useState("메시를 읽는 중…");
  const [stats, setStats] = useState<{ source: AssetEditableSource; size: number[]; triangles: number; libraries: string[] }[]>([]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const models: Group[] = [];
    const material = new MeshNormalMaterial({ side: DoubleSide });
    let renderer: WebGLRenderer | undefined;
    async function load() {
      const bounds = new Box3();
      const measurements = [];
      for (const source of before ? [after, before] : [after]) {
        const response = await fetch(endpoint + "&source=" + encodeURIComponent(source.candidateId), { signal: controller.signal });
        if (!response.ok) throw new Error("메시 원본을 열 수 없습니다.");
        const bytes = await response.arrayBuffer();
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
        if (controller.signal.aborted) return;
        if (hash !== source.sha256) throw new Error("보관된 메시의 SHA-256이 일치하지 않습니다.");
        const obj = new TextDecoder().decode(bytes);
        const libraries = objMaterialLibraries(obj);
        const model = new OBJLoader().parse(obj);
        models.push(model);
        let triangles = 0;
        model.traverse(node => {
          if (!(node instanceof Mesh)) return;
          const geometry = node.geometry;
          triangles += Math.floor((geometry.index?.count ?? geometry.getAttribute("position").count) / 3);
          const old: Material[] = Array.isArray(node.material) ? node.material : [node.material];
          old.forEach(m => m.dispose());
          node.material = material;
        });
        const box = new Box3().setFromObject(model);
        const size = box.getSize(new Vector3());
        if (box.isEmpty() || !Number.isFinite(size.length()) || size.length() <= 0) throw new Error("메시 크기를 확인할 수 없습니다.");
        measurements.push({ source, size: size.toArray(), triangles, libraries });
        bounds.union(box);
      }
      setStats(measurements);
      const radius = bounds.getSize(new Vector3()).length() * 0.56, center = bounds.getCenter(new Vector3());
      try { renderer = new WebGLRenderer({ canvas: canvas.current!, antialias: true }); }
      catch { throw new Error("3D 화면을 열 수 없습니다. 메시 규격은 아래 표에서 확인하세요."); }
      renderer.setSize(600, 360, false);
      renderer.setClearColor(0x171d29);
      const scene = new Scene();
      scene.add(...models);
      const camera = new OrthographicCamera(-radius * 5/3, radius * 5/3, radius, -radius, radius / 100, radius * 8);
      draw.current = (showOriginal, rotation) => {
        const index = showOriginal && models.length === 2 ? 1 : 0;
        models.forEach((model, i) => { model.visible = i === index; });
        const yaw = Math.PI / 4 + rotation * Math.PI / 4;
        camera.position.set(Math.sin(yaw), 0.65, Math.cos(yaw)).normalize().multiplyScalar(radius * 3).add(center);
        camera.lookAt(center);
        renderer!.render(scene, camera);
      };
      draw.current(false, 0);
      setReady(true);
      setStatus("");
    }
    load().catch(error => { if (!controller.signal.aborted) setStatus(error instanceof Error ? error.message : "메시를 표시할 수 없습니다."); });
    return () => {
      controller.abort(); draw.current = undefined;
      models.forEach(model => model.traverse(node => { if (node instanceof Mesh) node.geometry.dispose(); }));
      material.dispose(); renderer?.dispose(); renderer?.forceContextLoss();
    };
  }, [after.sha256, after.candidateId, before?.sha256, before?.candidateId, endpoint]);
  useEffect(() => { draw.current?.(original, angle); }, [original, angle, ready]);
  const [selected, baseline] = stats;
  const signed = (value: number) => value.toLocaleString("ko-KR", { signDisplay: "exceptZero", maximumSignificantDigits: 5 });
  const added = baseline && selected.libraries.filter(name => !baseline.libraries.includes(name));
  const removed = baseline && baseline.libraries.filter(name => !selected.libraries.includes(name));
  return <section aria-label="OBJ 형태 검토">
    {status && <p role="status">{status}</p>}
    {stats.length > 0 && <table aria-label="OBJ 메시 규격 비교">
      <thead><tr><th scope="col">시안</th><th scope="col">가로 × 높이 × 깊이 (OBJ 단위)</th><th scope="col">삼각형 수</th><th scope="col">원본 재질 참조 (mtllib)</th></tr></thead>
      <tbody>{stats.map((item, i) => <tr key={i}><th scope="row">{i === 1 ? "기준 메시" : "선택한 메시"}</th>
        <td>{item.size.map(n => Number(n.toPrecision(5))).join(" × ")}</td><td>{item.triangles.toLocaleString("ko-KR")}</td>
        <td className="whitespace-pre-wrap break-all">{item.libraries.join("\n") || "선언 없음"}</td></tr>)}</tbody>
      {baseline && <tfoot><tr><th scope="row">기준 대비 변화</th>
        <td>{selected.size.map((value, axis) => signed(value - baseline.size[axis])).join(" × ")}</td>
        <td>{(selected.triangles - baseline.triangles).toLocaleString("ko-KR", { signDisplay: "exceptZero" })}</td>
        <td className="whitespace-pre-wrap break-all">{[
          added?.length ? "추가 · " + added.join(", ") : "",
          removed?.length ? "제거 · " + removed.join(", ") : "",
        ].filter(Boolean).join("\n") || "참조 변화 없음"}</td>
      </tr></tfoot>}
    </table>}
    {stats.length > 0 && <button type="button" className="btn" onClick={() => {
      const rows = [["프로젝트", "에셋 ID", "대장 개정", "구분", "시안 ID", "OBJ 파일", "SHA-256",
        "가로 (OBJ 단위)", "높이 (OBJ 단위)", "깊이 (OBJ 단위)", "삼각형 수", "원본 재질 참조 (mtllib)"],
        ...stats.map(({source, size, triangles, libraries}, i) => [record.project, record.id, String(record.revision),
          i === 1 ? "기준 메시" : "선택한 메시", source.candidateId, source.name, source.sha256, ...size.map(String), String(triangles), libraries.join("\n") || "선언 없음"])];
      downloadBlob(new Blob([spreadsheetCsv(rows)], {type: "text/csv;charset=utf-8"}),
        `OBJ-규격-${record.id}-r${record.revision}-${after.sha256.slice(0, 12)}.csv`);
    }}>OBJ 규격표 저장 (.csv)</button>}
    <canvas ref={canvas} hidden={!ready} className="w-full max-w-xl" aria-label={original ? "기준 OBJ 메시의 입체 형상" : "선택한 OBJ 메시의 입체 형상"} />
    {ready && <>
      <p>현재 표시 · {original ? "기준 메시" : "선택한 메시"} · 형태 검토용 재질</p>
      {before && <button type="button" className="btn" onClick={() => setOriginal(!original)}>{original ? "수정 후 보기" : "같은 시점에서 수정 전 보기"}</button>}
      <button type="button" className="btn" onClick={() => setAngle(value => (value + 1) % 8)}>45° 회전</button>
    </>}
  </section>;
}
