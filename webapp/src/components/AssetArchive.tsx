import { downloadBlob } from "../lib/reports";
import { spreadsheetCsv } from "../lib/csv-export";
import {useEffect,useRef,useState} from "react";
import type {AssetSummary} from "../../server/asset-summary.mjs";
import {assetLabels,openAssetResult,readImageReference} from "../lib/asset-activity";
import { licenseLabels } from "../../shared/asset-license";
import { lineageLabels } from "../../shared/asset-origin";
function matchingImages(item: AssetSummary, query: string) {
  if (!query) return [];
  return (item.images ?? []).filter(image => [image.id, image.name, image.artist, ...(image.reviewers ?? [])]
    .some(field => field?.normalize("NFC").toLowerCase().includes(query)));
}

function matchesArchiveSearch(item: AssetSummary, query: string) {
  if (!query || matchingImages(item, query).length > 0) return true;
  const fields = [item.id, item.title, ...(item.meshRights ?? item.pendingMeshes ?? []).map(mesh => mesh.name)];
  for (const image of item.failedInspections ?? []) {
    fields.push(image.name, ...image.errors);
    for (const child of image.revisions ?? []) fields.push(child.name);
  }
  for (const mesh of item.rejectedMeshes ?? []) {
    fields.push(mesh.name, mesh.reviewer ?? "", mesh.reason ?? "");
    for (const child of mesh.followUps ?? []) fields.push(child.name);
  }
  return fields.some(field => field.normalize("NFC").toLowerCase().includes(query));
}

async function readArchive(project: string, signal: AbortSignal): Promise<AssetSummary[]> {
  const response = await fetch(`/api/asset-pipeline?project=${encodeURIComponent(project)}`, {signal, cache:"no-store"});
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error || "목록 조회 실패");
  return result.records;
}

function transferComparison(item: AssetSummary) {
  if (!item.transferAt) return "전송 기록 없음";
  if (!item.transferredImage || item.approvedImage === undefined) return "대조 정보 없음";
  if (!item.approvedImage) return "현재 승인본 없음";
  return item.approvedImage.id === item.transferredImage.id ? "현재 승인본과 일치" : "현재 승인본과 다름";
}

function restoredImage(item: AssetSummary) {
  return item.needsRestoreReview ? item.images?.find(candidate => candidate.id === item.restoreCandidateId) : undefined;
}

function RestoredImageReview({ item }: { item: AssetSummary }) {
  const image = restoredImage(item);
  return <div>
    <p>복원한 프로젝트에서 사용할 시안을 다시 검토해 승인하세요.</p>
    {image && <button className="btn tiny" onClick={() => openAssetResult(item.project, item.id, { imageVersion: image.id })}>
      복원 전 승인 시안 {image.version} 열기 · {image.name}
    </button>}
  </div>;
}

function approvedLineage(item: AssetSummary) {
  const image = item.approvedImage;
  if (image === null) return "승인본 없음";
  if (!image?.lineage) return "미기록";
  const label = lineageLabels[image.lineage];
  return image.aiSourceVersion ? `${label} (시안 ${image.aiSourceVersion})` : label;
}

type LineageStatus = keyof typeof lineageLabels;
type LineageFilter = "all" | LineageStatus | `approved-${LineageStatus}` | "no-approval";

function matchesLineage(item: AssetSummary, filter: LineageFilter) {
  if (filter === "all") return true;
  if (filter === "no-approval") return item.approvedImage === null;
  if (filter === "ai" || filter === "human" || filter === "unknown") return (item.lineageCounts?.[filter] ?? 0) > 0;
  return !!item.approvedImage && filter === `approved-${item.approvedImage.lineage ?? "unknown"}`;
}

export function AssetArchive({project, projects, initialRestoredOnly = false}:{project:string; initialRestoredOnly?:boolean; projects: readonly { id: string; name: string }[]}){
  const [items,setItems]=useState<AssetSummary[]>([]),[error,setError]=useState(""),[loading,setLoading]=useState(true);
  const [filter,setFilter]=useState<"all"|"unknown"|"restricted"|"approved-review">("all");
  const [meshLicense,setMeshLicense]=useState<"all" | keyof typeof licenseLabels>("all");
  const [lineage,setLineage]=useState<LineageFilter>("all");
  const [restoredOnly,setRestoredOnly]=useState(initialRestoredOnly);
  const [failedOnly,setFailedOnly]=useState(false);
  const [commentsOnly,setCommentsOnly]=useState(false);
  const [meshesOnly,setMeshesOnly]=useState(false);
  const [rejectedOnly,setRejectedOnly]=useState(false);
  const [awaitingUpload,setAwaitingUpload]=useState(false);
  const [reload,setReload]=useState(0);
  const [search,setSearch]=useState("");
  const reference = readImageReference(search);
  const otherProject = reference && reference.project !== project ? projects.find(entry => entry.id === reference.project) : undefined;
  const query = search.trim().normalize("NFC").toLowerCase();
  const exportRequest = useRef<AbortController | null>(null);
  function filteredItems(records: AssetSummary[]) {
  const listedItems = awaitingUpload ? records.map(item => ({
    ...item, rejectedMeshes: item.rejectedMeshes?.filter(mesh => !mesh.followUps?.length),
  })).filter(item => item.rejectedMeshes?.length) : records;
  return listedItems.filter(item=>matchesArchiveSearch(item, query) && (!failedOnly || !!item.failedInspections?.length) && (!rejectedOnly || !!item.rejectedMeshes?.length) && (!meshesOnly || !!item.pendingMeshes?.length) && (!commentsOnly || !!item.commentedVersions?.length) && (!restoredOnly || item.needsRestoreReview) &&
    (filter==="all" || (filter === "approved-review" ? !!item.approvedImage && item.approvedImage.license !== "user_confirmed" : (item.licenseCounts?.[filter] ?? 0)>0)) &&
    matchesLineage(item, lineage) &&
    (meshLicense==="all" || item.meshRights?.some(mesh => mesh.license === meshLicense)));
  }
  const visible = filteredItems(items);
  const referencedAsset = reference && items.find(item => item.project === project && item.id === reference.id);
  const referencedImage = referencedAsset && referencedAsset.images?.find(image => image.id === reference?.imageVersion);
  function exportList(records: AssetSummary[]) {
    const headings = ["프로젝트", "에셋 ID", "에셋 제목", "대장 개정", "검토 상태", "시안 수", "계보에 AI 사용이 기록된 시안 수",
      "사용 제한 시안 수", "사용권 확인 필요 시안 수", "사용자 사용권 확인 시안 수", "Windows 빌드 증거 수", "최종 변경 시각",
      "사용 제한 OBJ 수", "사용권 확인 필요 OBJ 수", "사용자 사용권 확인 OBJ 수", "전 단계 사람 제작 기록 시안 수", "제작 경로 확인 필요 시안 수", "등록 당시 규격 미통과 시안 수",
      "현재 승인 시안 번호", "현재 승인 파일명", "현재 승인 이미지 ID", "승인본 사용권 (기준 버전 포함)",
      "최근 Unity 전송 기록 시안 번호", "전송 이미지 ID", "승인본·전송 기록 대조", "승인본 제작 경로 (기준 버전 포함)",
      "승인본 사용권 판정 시안 번호", "판정 시안 파일명", "판정 시안 이미지 ID",
      "복원 전 승인 시안 번호", "복원 전 승인 파일명", "복원 재검토 시안 참조 (아트 보관함 검색)"];
    const count = (value?: number) => value === undefined ? "미기록" : String(value);
    const rows = records.map(item => {
      const restored = restoredImage(item);
      return [item.project, item.id, item.title, String(item.revision),
      item.needsRestoreReview ? "백업 복원 후 검토 대기" : assetLabels[item.status], String(item.candidates), count(item.aiLineageCount),
      count(item.licenseCounts?.restricted), count(item.licenseCounts?.unknown), count(item.licenseCounts?.user_confirmed),
      count(item.buildEvidenceCount), new Date(item.updatedAt).toISOString(),
      ...(["restricted", "unknown", "user_confirmed"] as const).map(status => count(item.meshRights?.filter(mesh => mesh.license === status).length)),
      count(item.lineageCounts?.human), count(item.lineageCounts?.unknown), count(item.failedInspections?.length),
      item.approvedImage ? String(item.approvedImage.version) : "", item.approvedImage?.name, item.approvedImage?.id,
      item.approvedImage ? licenseLabels[item.approvedImage.license] : (item.approvedImage === null ? "승인본 없음" : "미기록"),
      item.transferredImage ? String(item.transferredImage.version) : "", item.transferredImage?.id, transferComparison(item), approvedLineage(item),
      item.approvedImage?.licenseBasis?.version?.toString(), item.approvedImage?.licenseBasis?.name, item.approvedImage?.licenseBasis?.id,
      restored?.version.toString(), restored?.name, restored && `${item.project}/${item.id}/${restored.id}`];
    });
    downloadBlob(new Blob([spreadsheetCsv([headings, ...rows])], { type: "text/csv;charset=utf-8" }), `에셋-목록-${project}.csv`);
  }
  async function exportLatest() {
    if (exportRequest.current) return;
    const controller = new AbortController();
    exportRequest.current = controller;
    setLoading(true);
    setError("");
    try {
      const records = await readArchive(project, controller.signal);
      if (controller.signal.aborted) return;
      setItems(records);
      exportList(filteredItems(records));
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "목록 조회 실패");
    } finally {
      exportRequest.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  useEffect(()=>{
    const controller=new AbortController();setLoading(true);setError("");setItems([]);
    void readArchive(project,controller.signal).then(records=>{
      if(!controller.signal.aborted)setItems(records);
    }).catch(error=>{if(!controller.signal.aborted)setError(error.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>{controller.abort();exportRequest.current?.abort();};
  },[project,reload]);
  return <section className="knowledge-form"><h3>제작 에셋·Unity 검증 기록</h3>
    <p>명세·시안·승인과 당시 검증 기록을 확인합니다. 목록을 열어도 AI 생성·Unity 작업은 실행되지 않습니다.</p>
    {loading&&<p role="status">에셋 목록을 읽고 있습니다…</p>}{error&&<p role="alert">{error}</p>}
    {!loading&&!error&&!items.length&&<p>저장된 제작 명세가 없습니다. 새 컨셉 아트 → 에셋 명세·시안 검토에서 시작하세요.</p>}
    <button className="btn tiny" disabled={loading} onClick={()=>setReload(value=>value+1)}>보관함 새로고침</button>
    <label>에셋·메시 검토 검색<input type="search" className="onb-key" value={search} onChange={event=>setSearch(event.target.value)} placeholder="시안 파일명, 리터치 담당자, 검토자, 이미지 ID·참조, 규격 오류, 반려 사유" /></label>
    {reference && reference.project !== project && (otherProject
      ? <button type="button" className="btn" onClick={()=>openAssetResult(reference.project, reference.id, { imageVersion: reference.imageVersion })}>
          {otherProject.name} 프로젝트로 전환해 검토 시안 열기</button>
      : <p role="status">이 PC에 등록된 프로젝트에서 {reference.project}을 찾을 수 없습니다.</p>)}
    {reference && reference.project !== project && !loading && !error && referencedImage &&
      <button type="button" className="btn" onClick={() => openAssetResult(project, reference.id, { imageVersion: referencedImage.id })}>
        현재 프로젝트의 동일 시안 열기 · {referencedAsset?.title} · 시안 {referencedImage.version} · {referencedImage.name}
      </button>}
    {reference?.project === project && !loading && !error && (referencedAsset
      ? referencedAsset.images && !referencedImage
        ? <p role="status">에셋은 있지만 전달받은 시안 버전이 현재 대장에 없습니다. 보관함을 새로고침하거나 보낸 팀원에게 버전을 확인하세요.</p>
        : <button type="button" className="btn" onClick={()=>openAssetResult(project, reference.id, { imageVersion: reference.imageVersion })}>
            검토 요청 시안 열기 · {referencedAsset.title}{referencedImage && ` · 시안 ${referencedImage.version} · ${referencedImage.name}`}</button>
      : <p role="status">현재 프로젝트에서 참조한 에셋을 찾을 수 없습니다.</p>)}
    <label>보관 시안 사용권<select value={filter} onChange={event=>setFilter(event.target.value as typeof filter)}>
      <option value="all">전체</option><option value="unknown">확인 필요 포함</option><option value="restricted">사용 제한 포함</option>
      <option value="approved-review">현재 승인본만 · 확인 필요 또는 사용 제한</option>
    </select></label>
    <label>시안 제작 경로<select value={lineage} onChange={event=>setLineage(event.target.value as typeof lineage)}>
      <option value="all">전체</option>
      <optgroup label="현재 승인본">{Object.entries(lineageLabels).map(([value,label])=><option key={value} value={`approved-${value}`}>승인본 · {label}</option>)}
        <option value="no-approval">현재 승인본 없음</option>
      </optgroup>
      <optgroup label="보관한 모든 시안">{Object.entries(lineageLabels).map(([value,label])=><option key={value} value={value}>보관 시안 · {label}</option>)}</optgroup>
    </select></label>
    <label>첨부 OBJ 사용권<select value={meshLicense} onChange={event=>setMeshLicense(event.target.value as typeof meshLicense)}>
      <option value="all">전체</option>{Object.entries(licenseLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
    </select></label>
    <label><input type="checkbox" checked={restoredOnly} onChange={event=>setRestoredOnly(event.target.checked)} />백업 복원 후 검토 대기만 보기</label>
    <label><input type="checkbox" checked={failedOnly} onChange={event=>setFailedOnly(event.target.checked)} />등록 당시 규격 미통과 시안이 있는 에셋만 보기</label>
    <label><input type="checkbox" checked={commentsOnly} onChange={event=>setCommentsOnly(event.target.checked)} />리터치 의견이 있는 에셋만 보기</label>
    <label><input type="checkbox" checked={meshesOnly} onChange={event=>setMeshesOnly(event.target.checked)} />메시 검토 대기만 보기</label>
    <label><input type="checkbox" checked={rejectedOnly} onChange={event=>setRejectedOnly(event.target.checked)} />반려된 메시가 있는 에셋만 보기</label>
    <label><input type="checkbox" checked={awaitingUpload} onChange={event=>setAwaitingUpload(event.target.checked)} />수정 OBJ 제출이 필요한 반려만 보기</label>
    <button type="button" className="btn tiny" disabled={loading || !!error || visible.some(item => item.project !== project)} onClick={exportLatest}>
      현재 에셋 목록 저장 (.csv) · {visible.length}건
    </button>
    {!loading && items.length>0 && !visible.length && !reference && <p>선택한 조건에 맞는 에셋이 없습니다.</p>}
    {visible.map(item=><section className="knowledge-form" key={item.id}><b>{item.title}</b><p>{item.needsRestoreReview ? "백업 복원 후 검토 대기" : assetLabels[item.status]} · 시안 {item.candidates}개 · {new Date(item.updatedAt).toLocaleString("ko-KR")}</p>
      {item.needsRestoreReview && <RestoredImageReview item={item} />}
      <p>{item.settingsAt?`Unity 설정·로딩 확인 기록: ${new Date(item.settingsAt).toLocaleString("ko-KR")} · 현재 상태·장면 적용은 미확인`:item.transferAt?"Unity 파일 복사 기록 있음 · 로딩·장면 적용 미확인":"Unity 가져오기 기록 없음"}</p>
      {matchingImages(item, query).map(image =>
        <div key={image.id}>
          <button className="btn tiny" onClick={() => openAssetResult(item.project, item.id, { imageVersion: image.id })}>
            검색된 시안 {image.version} · {image.name}
          </button>
          {image.artist && <p>리터치 담당 · {image.artist}</p>}
          {!!image.reviewers?.length && <p>채택·반려·복원 검토자 · {image.reviewers.join(", ")}</p>}
          <details><summary>시안 {image.version} 팀원에게 전달</summary>
            <label>받는 팀원의 아트 보관함 검색창에 붙여 넣을 참조
              <input className="onb-key" readOnly value={`${item.project}/${item.id}/${image.id}`} onFocus={event => event.target.select()} />
            </label>
          </details>
        </div>)}
      {item.licenseCounts && <p>기준 버전 포함 · 확인 필요 {item.licenseCounts.unknown}개 · 사용 제한 {item.licenseCounts.restricted}개 · 사용자 확인 {item.licenseCounts.user_confirmed}개</p>}
      {(filter === "unknown" || filter === "restricted") && item.images?.filter(image => image.license === filter).map(image => {
        const basis = item.images?.find(candidate => candidate.id === image.licenseBasisId);
        return <div key={image.id}>
          <button className="btn tiny" onClick={() => openAssetResult(item.project, item.id, { imageVersion: image.id })}>
            {licenseLabels[filter]} · 시안 {image.version} · {image.name}</button>
          {basis && basis.id !== image.id && <button className="btn tiny" onClick={() => openAssetResult(item.project, item.id, { imageVersion: basis.id })}>
            시안 {image.version}의 사용권 근거 · 시안 {basis.version} · {basis.name}</button>}
          {image.licenseBasisId === null && <p>시안 {image.version}의 기준 버전 연결을 확인하세요.</p>}
        </div>;
      })}
      {item.transferredImage && <button className="btn tiny" onClick={()=>openAssetResult(item.project,item.id,{imageVersion:item.transferredImage!.id})}>
        최근 Unity 전송 기록 · 시안 {item.transferredImage.version} · {item.transferredImage.name} · {transferComparison(item)}
      </button>}
      {item.approvedImage && <button className="btn tiny" onClick={()=>openAssetResult(item.project,item.id,{imageVersion:item.approvedImage!.id})}>
        현재 승인본 · 시안 {item.approvedImage.version} · {item.approvedImage.name} · 사용권 {licenseLabels[item.approvedImage.license]} · {approvedLineage(item)}
      </button>}
      {item.approvedImage?.licenseBasis && item.approvedImage.licenseBasis.id !== item.approvedImage.id &&
        <button className="btn tiny" onClick={() => openAssetResult(item.project, item.id, { imageVersion: item.approvedImage!.licenseBasis!.id })}>
          승인본 사용권 근거 보기 · 시안 {item.approvedImage.licenseBasis.version} · {item.approvedImage.licenseBasis.name}
        </button>}
      {item.approvedImage?.licenseBasis === null && <p>승인본의 사용권을 판정할 기준 시안을 찾을 수 없습니다.</p>}
      {item.lineageCounts && <p>원본부터 각 시안까지 · AI 사용 기록 {item.lineageCounts.ai}개 · 전 단계 사람 제작 기록 {item.lineageCounts.human}개 · 제작 경로 확인 필요 {item.lineageCounts.unknown}개</p>}
      {!!item.buildEvidenceCount && <p>저장된 Windows A/B 비교 {item.buildEvidenceCount}건</p>}
      {meshLicense !== "all" && item.meshRights?.filter(mesh=>mesh.license===meshLicense).map(mesh=>
        <button className="btn tiny" key={"rights-" + mesh.id} onClick={()=>openAssetResult(item.project,item.id,{meshVersion:mesh.id})}>
          v{mesh.version} · {mesh.name} · {licenseLabels[mesh.license]} 근거 보기</button>)}
      {item.pendingMeshes?.map(mesh => <button className="btn tiny" key={mesh.id}
        onClick={()=>openAssetResult(item.project,item.id,{meshVersion:mesh.id})}>v{mesh.version} 메시 검토 · {mesh.name}</button>)}
      {item.rejectedMeshes?.map(mesh => <div key={"rejected-" + mesh.id}>
        <button className="btn tiny" onClick={()=>openAssetResult(item.project,item.id,{meshVersion:mesh.id})}>v{mesh.version} 메시 반려 사유 · {mesh.name}</button>
        {!mesh.followUps?.length && <span> · 수정 OBJ 제출 대기</span>}
        {(mesh.reviewer || mesh.reason) && <p>{[mesh.reviewer, mesh.reason].filter(Boolean).join(" · ")}</p>}
        {mesh.followUps?.map(child => <button className="btn tiny" key={child.id}
          onClick={()=>openAssetResult(item.project,item.id,{meshVersion:child.id})}>후속 v{child.version} · {child.name} · {child.status === "approved" ? "승인" : child.status === "rejected" ? "반려" : "검토 대기"}</button>)}
      </div>)}
      {item.failedInspections?.map(image => <div key={"inspection-" + image.id}>
        <button className="btn tiny" onClick={()=>openAssetResult(item.project,item.id,{imageVersion:image.id})}>v{image.version} 규격 미통과 · {image.name}</button>
        {image.revisions?.map(child => <button className="btn tiny" key={child.id}
          onClick={()=>openAssetResult(item.project,item.id,{imageVersion:child.id})}>
          v{image.version}의 수정본 v{child.version} · {child.name} · {child.passed == null ? "검사 미기록" : child.passed ? "규격 통과" : "규격 미통과"}
        </button>)}
      </div>)}
      {item.commentedVersions?.map(version => <button className="btn tiny" key={version.id}
        onClick={()=>openAssetResult(item.project,item.id,version.id)}>v{version.version} 검토 의견 {version.count}건 열기</button>)}
      <button className="btn" onClick={()=>openAssetResult(item.project,item.id)}>에셋·검증 기록 열기</button>
    </section>)}
  </section>;
}
