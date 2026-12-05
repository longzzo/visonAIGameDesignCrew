import { useEffect, useState } from "react";
import { artGroups, fileGroups, packedGroup, packedSummary, packedHint } from "../../shared/packed-files";
import type { WindowsBuildReceipt } from "../../shared/build-workers";
import { SteamOperationsPanel } from "./SteamOperationsPanel";
import { SteamDesignPanel } from "./SteamDesignPanel";
import { CombatProofPanel } from "./CombatProofPanel";
import { ReleaseReport } from "./ReleaseReport";
import { openAssetResult } from "../lib/asset-activity";
import { steamScopeFieldsByRule, preGeneratedEvidenceNote, buildAssetOrigin, buildOriginSummary, restrictedAssetSources, unconfirmedLicenseSources, missingLicenseNotes, INITIAL_STEAM_SCOPE, STEAM_ASSET_LICENSES, STEAM_ASSET_ORIGINS, STEAM_INVENTORY_SCOPE, STEAM_ASSET_STATES,
  duplicateAssetHelp, type SteamAssets, type SteamCandidateView, type SteamCheck, type SteamScope } from "../../shared/steam-release";

const labels: Record<SteamCheck["state"], string> = { pending: "확인 대기", blocked: "보류", review: "재검토", pass: "팀 확인", na: "범위 제외" };
const localDate = (time: number) => new Date(time + 9 * 3_600_000).toISOString().slice(0, 16).replace("T", " ") + " KST";
const aiOptions = <><option value="unknown">확인 전</option><option value="yes">사용</option><option value="no">미사용</option></>;
type ReleaseDashboard = { builds: WindowsBuildReceipt[]; candidates: SteamCandidateView[] };

function PackedAssetsReview({ assets, project }: { assets: SteamAssets; project: string }) {
  const [filter, setFilter] = useState<"all" | "aiRecorded" | "needsSource">("all");
  const [rightsFilter, setRightsFilter] = useState("all");
  const [group, setGroup] = useState("all");
  const [query, setQuery] = useState("");
  const needle = query.trim().normalize().toLowerCase();
  const unlistedArt = assets.rows.filter(row => row.status === "unlisted" && artGroups.includes(packedGroup(row.path))).length;
  function reset(art: boolean) {
    setQuery(""); setFilter("all"); setGroup(art ? "art" : "all"); setRightsFilter(art ? "unlisted" : "all");
  }
  const visible = assets.rows.filter(row => (filter === "all" || buildAssetOrigin(row)[filter])
    && (group === "all" || (group === "art" ? artGroups.includes(packedGroup(row.path)) : packedGroup(row.path) === group))
    && (!needle || [row.path, row.sha256, row.ledger?.title, ...(row.matches?.map(match => match.title) ?? [])]
      .some(value => value?.normalize().toLowerCase().includes(needle)))
    && (rightsFilter === "all" || row.status === rightsFilter
      || rightsFilter === "restricted" && restrictedAssetSources(row).length > 0
      || rightsFilter === "unconfirmed" && unconfirmedLicenseSources(row).length > 0
      || rightsFilter === "missingNotes" && missingLicenseNotes(row).length > 0));
  const linked = assets.rows.filter(asset => asset.ledger).length;
  return <details className="orch-card card-output">
    <summary>수록 에셋과 권리{assets.state === "available" && ` · Unity 수록 목록 ${assets.rows.length}개 · 대장 연결 ${linked}개`}</summary>
    {assets.state === "missing" && <p>Unity 수록 목록을 포함한 Windows 빌드를 연결하세요.</p>}
    {assets.state === "unreadable" && <p>에셋 대장을 읽지 못했습니다. 에셋 대장을 확인한 뒤 후보를 다시 여세요.</p>}
    {assets.state === "available" && <>
      <p>{STEAM_INVENTORY_SCOPE} 제작 방식과 사용권은 연결된 대장 기록에서 확인하세요.</p>
      {assets.rows.length > 0 && <div className="md">
        <p>{buildOriginSummary(assets.rows)}</p>
        <p>{packedSummary(assets.rows)}</p>
        <p>{packedHint}</p>
        <button type="button" className="btn small" disabled={!unlistedArt} onClick={() => reset(true)}>대장 미연결 아트 {unlistedArt}개만 보기</button>
        <button type="button" className="btn small" onClick={() => reset(false)}>전체 파일 다시 보기</button>
        <p><label>파일 종류 <select value={group} onChange={event => setGroup(event.target.value)}>
          <option value="all">모든 종류</option><option value="art">아트 파일 모아 보기</option>
          {fileGroups.map(name => <option key={name}>{name}</option>)}
        </select></label> <label>수록 파일 검색 <input type="search" placeholder="경로, 대장 제목, SHA-256" value={query} onChange={event => setQuery(event.target.value)} /></label></p>
        <label>제작 경위로 찾기<select value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
          <option value="all">전체 파일</option><option value="aiRecorded">AI 사용 기록 있음</option><option value="needsSource">제작 경위 확인 필요</option>
        </select></label>
        <label>대장·사용권 상태로 찾기<select value={rightsFilter} onChange={event => setRightsFilter(event.target.value)}>
          <option value="all">모든 상태</option><option value="restricted">사용 제한이 기록된 파일</option>
          <option value="unconfirmed">사용권 상태 미확인</option>
          <option value="missingNotes">사용권 근거 미입력</option>
          {Object.entries(STEAM_ASSET_STATES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <p role="status">전체 {assets.rows.length}개 중 {visible.length}개 표시{!visible.length && " · 해당하는 수록 파일이 없습니다."}</p>
        <table aria-label="Unity 수록 에셋과 권리">
          <thead><tr><th scope="col">빌드 수록 파일</th><th scope="col">대장·사용권</th></tr></thead>
          <tbody>{visible.map(asset => <tr key={asset.path}>
            <td title={asset.path}>{asset.path.split("/").at(-1)}<br />{packedGroup(asset.path)} · <code title={asset.sha256}>{asset.sha256.slice(0, 12)}</code></td>
            <td>{STEAM_ASSET_STATES[asset.status]}
              {asset.matches && <details>
                <summary>일치하는 대장 후보 {asset.matches.length}개 보기</summary>
                <p>{duplicateAssetHelp}</p>
                <ul>{asset.matches.map(match => <li key={match.id + match.imageId + match.name}>
                  {match.title} · 시안 {match.version} · {match.name}<br />
                  <code title={match.id}>{match.id.slice(6, 14)}</code>{" "}
                  <button type="button" className="btn small"
                    aria-label={match.title + " 시안 " + match.version + " 후보 이력 열기 " + match.id}
                    onClick={() => openAssetResult(project, match.id, match.mesh
                      ? { meshVersion: match.imageId } : { imageVersion: match.imageId })}>후보 이력 열기</button>
                </li>)}</ul>
              </details>}
              {asset.ledger?.mesh?.reviewIssue && <p>{asset.ledger.mesh.reviewIssue}</p>}
              {restrictedAssetSources(asset).map((source, index) => <p key={index}>사용 제한 · {source}</p>)}
              {unconfirmedLicenseSources(asset).map((source, index) => <p key={"unconfirmed-" + index}>사용권 미확인 · {source}</p>)}
              {asset.ledger && <details>
                <summary>{asset.ledger.title}</summary>
                {asset.ledger.replacementImage && <button type="button" className="btn small"
                  onClick={() => openAssetResult(project, asset.ledger!.id, { imageVersion: asset.ledger!.replacementImage!.id })}>
                  현재 승인 시안 {asset.ledger.replacementImage.version} 열기 · {asset.ledger.replacementImage.name}</button>}
                {asset.ledger.replacementImage === null && <p>현재 대장에 승인된 시안이 없습니다.</p>}
                {asset.ledger.mesh && <p>연결된 OBJ · {asset.ledger.mesh.name} · {STEAM_ASSET_ORIGINS[asset.ledger.mesh.origin]} · {STEAM_ASSET_LICENSES[asset.ledger.mesh.license]} · {asset.ledger.mesh.notes || "근거 미입력"} · 아래는 기준 시안의 제작 이력입니다.</p>}
                <button type="button" className="btn small" onClick={() => {
                  const { id, lineage, mesh } = asset.ledger!;
                  const sha256 = lineage.at(-1)?.sha256;
                  const version = sha256 && `image-${sha256}`;
                  openAssetResult(project, id, version ? (mesh ? { meshVersion: version } : { imageVersion: version }) : undefined);
                }}>{asset.ledger.lineage.length ? (asset.ledger.mesh ? "수록 OBJ 검토 열기" : "수록 이미지 버전 열기") : "이 에셋 대장 열기"}</button>
                <ul>{asset.ledger.lineage.map((version, index) => <li key={version.sha256}>
                  {index === 0 && asset.status !== "lineage_incomplete" ? "원본" : "리터치"} · {version.name} · {STEAM_ASSET_ORIGINS[version.origin]}
                  {version.artist && " · " + version.artist} · {STEAM_ASSET_LICENSES[version.license]}
                  <div>{version.licenseNotes?.trim() || "사용권 근거 미입력"}</div>
                  {(index < asset.ledger!.lineage.length - 1 || asset.ledger!.mesh) && <button type="button" className="btn small"
                    aria-label={version.name + " 시안 기록 열기"} onClick={() => openAssetResult(project, asset.ledger!.id, { imageVersion: "image-" + version.sha256 })}>
                    시안 기록 열기</button>}
                </li>)}</ul>
              </details>}
            </td>
          </tr>)}</tbody>
        </table>
      </div>}
    </>}
  </details>;
}

function RuleCard({ check, candidate, busy, pendingFields, onReview }: {
  check: SteamCheck; candidate: SteamCandidateView; busy: boolean;
  pendingFields: string[];
  onReview: (rule: string, verdict: "pass" | "hold", reference: string, playtestId: string) => void;
}) {
  const [reference, setReference] = useState("");
  const [playtest, setPlaytest] = useState("");
  const direct = candidate.playtests.filter(result => result.capture === "player" && !result.truncated);
  return <details className="orch-card card-output">
    <summary>{check.label} · {labels[check.state]}</summary>
    <p>{check.owner} · {check.guidance}</p>
    {check.source && <p><a className="btn small" href={check.source.url} target="_blank" rel="noreferrer">{check.source.label}</a>
      {" · "}원문 확인 {check.source.checkedOn}{check.source.effectiveOn && " · 적용 " + check.source.effectiveOn}</p>}
    {pendingFields.length > 0 && <p role="status">먼저 출시 범위를 저장하세요 · {pendingFields.join(", ")}</p>}
    {check.hint && <p role="status">{check.hint}</p>}
    {check.decision && <p>최근 기록 · {check.decision.reviewer} · {localDate(check.decision.at)}<br />{check.decision.reference}</p>}
    {check.state !== "na" && <div className="knowledge-form">
      {check.id === "qa" && <label>같은 빌드의 직접 플레이
        <select className="model-select" aria-label="같은 빌드의 직접 플레이" value={playtest} onChange={event => setPlaytest(event.target.value)}>
          <option value="">{direct.length ? "기록 선택" : "연결할 직접 플레이 기록 없음"}</option>
          {direct.map(result => <option key={result.sessionId} value={result.sessionId}>{result.sessionId.slice(0, 8)} · {Math.floor(result.durationMs / 1000)}초</option>)}
        </select>
      </label>}
      <label>확인 근거<textarea className="model-select" aria-label={check.label + " 확인 근거"} maxLength={1200} value={reference}
        onChange={event => setReference(event.target.value)} placeholder="검토한 자료 위치 또는 접수 기록과 확인 내용" /></label>
      <div className="knowledge-actions">
        <button className="btn small" disabled={busy || pendingFields.length > 0 || !reference.trim() || Boolean(check.state === "blocked" && check.hint) || check.id === "qa" && !playtest}
          onClick={() => onReview(check.id, "pass", reference, playtest)}>팀 확인 기록</button>
        <button className="btn small" disabled={busy || pendingFields.length > 0 || !reference.trim()} onClick={() => onReview(check.id, "hold", reference, "")}>보류 기록</button>
      </div>
    </div>}
  </details>;
}

const scopeLabels: Record<keyof SteamScope, string> = {
  appId: "Steam AppID", regions: "배포 지역", account: "초기 타이틀 대기 적용", feePaidAt: "수수료 결제 시각",
  comingSoonAt: "Coming Soon 공개 시각", plannedAt: "공개 예정 시각", preGenerated: "사전 생성 AI", liveGenerated: "실행 중 생성 AI",
};
function scopeValue(value: string) {
  return ({ unknown: "확인 전", initial: "적용", other: "적용 없음 확인", yes: "사용", no: "미사용" }[value] ?? value) || "(빈 값)";
}

export function SteamReleasePanel({ project, onOpenPlaytests }: { project: string; onOpenPlaytests: () => void }) {
  const endpoint = "/api/steam-release?" + new URLSearchParams({ project });
  const [dashboard, setDashboard] = useState<ReleaseDashboard>({ builds: [], candidates: [] });
  const [selected, setSelected] = useState("");
  const [newBuild, setNewBuild] = useState("");
  const [scope, setScope] = useState<SteamScope>(INITIAL_STEAM_SCOPE);
  const [scopeBase, setScopeBase] = useState({ revision: -1, scope: INITIAL_STEAM_SCOPE });
  const [conflicts, setConflicts] = useState<(keyof SteamScope)[]>([]);
  function openScope(value: Pick<SteamCandidateView, "revision" | "scope">) {
    setScopeBase({ revision: value.revision, scope: value.scope });
    setScope(value.scope);
    setConflicts([]);
  }
  const [reviewer, setReviewer] = useState("");
  const [approvalNote, setApprovalNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const candidate = dashboard.candidates.find(item => item.id === selected);
  const pendingFields = (Object.keys(scopeLabels) as (keyof SteamScope)[]).filter(key =>
    candidate && (scope[key] !== candidate.scope[key] || conflicts.includes(key)));
  const originNote = candidate && preGeneratedEvidenceNote(scope.preGenerated, candidate.assets);

  async function load(signal?: AbortSignal) {
    const response = await fetch(endpoint, { signal });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "출시 후보를 읽지 못했습니다.");
    setDashboard(data);
    return data as ReleaseDashboard;
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then(data => {
      if (!controller.signal.aborted && data.candidates[0]) {
        setSelected(data.candidates[0].id);
        openScope(data.candidates[0]);
      }
    }).catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [endpoint]);
  async function refreshCandidate() {
    setBusy(true);
    setError("");
    try {
      const latest = (await load()).candidates.find(item => item.id === selected);
      if (latest && !conflicts.length && scope === scopeBase.scope) openScope(latest);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  async function act(action: string, fields: Record<string, unknown>) {
    setError("");
    if ((action === "review" || action === "approve" || action === "design-review") && !reviewer.trim()) {
      setError("검토자 이름을 입력하세요.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: selected, revision: action === "scope" ? scopeBase.revision : candidate?.revision, reviewer, ...fields }) });
      const data = await response.json();
      if (response.status === 409 && action === "scope" && data.scopeConflict) {
        const latest: Pick<SteamCandidateView, "revision" | "scope"> = data.scopeConflict;
        const fields = Object.keys(scopeLabels) as (keyof SteamScope)[];
        const edited = fields.filter(key => scope[key] !== scopeBase.scope[key]);
        const overlapping = edited.filter(key => latest.scope[key] !== scopeBase.scope[key] && latest.scope[key] !== scope[key]);
        setScope({ ...latest.scope, ...Object.fromEntries(edited.map(key => [key, scope[key]])) });
        setScopeBase(latest);
        setConflicts(overlapping);
        setError(overlapping.length ? data.error : "팀원의 변경과 내 편집을 합쳤습니다. 값을 확인한 뒤 저장하세요.");
        await load();
        return;
      }
      if (response.status === 409 && (data.refreshAssets || action === "approve")) await load();
      if (!response.ok || !data.ok) throw new Error(data.error || "출시 검토 기록을 저장하지 못했습니다.");
      const updated = data.candidate as SteamCandidateView;
      setSelected(updated.id);
      if (action === "scope" || action === "create" || (!conflicts.length && scope === scopeBase.scope)) openScope(updated);
      if (action === "create") setNewBuild("");
      if (action === "approve") setApprovalNote("");
      await load();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  function update<K extends keyof SteamScope>(field: K, value: SteamScope[K]) {
    setScope(current => ({ ...current, [field]: value }));
  }

  const choices = dashboard.builds.filter(build => !dashboard.candidates.some(item => item.id === build.jobId));
  const direct = candidate?.playtests.filter(item => item.capture === "player" && !item.truncated).length ?? 0;
  const automated = candidate?.playtests.filter(item => item.capture === "automated").length ?? 0;
  return <div className="doc-split">
    <div className="doc-list">
      <section className="knowledge-form">
        <label>완료된 Windows 빌드
          <select className="model-select" aria-label="완료된 Windows 빌드" value={newBuild} onChange={event => setNewBuild(event.target.value)}>
            <option value="">빌드 선택</option>
            {choices.map(build => <option key={build.jobId} value={build.jobId}>{build.buildGuid.slice(0, 12)} · {localDate(build.createdAt)}</option>)}
          </select>
        </label>
        <button className="btn small" disabled={!newBuild || busy} onClick={() => void act("create", { id: newBuild })}>Steam 후보 연결</button>
      </section>
      {dashboard.candidates.map(item => <button className={`doc-list-item ${selected === item.id ? "active" : ""}`} key={item.id}
        disabled={busy} onClick={() => { setSelected(item.id); openScope(item); setError(""); }}>
        <span className="doc-item-title">Steam · Windows · {item.build.buildGuid.slice(0, 8)}</span>
        <span className="dim">개정 {item.revision} · {item.localApprovalCurrent ? "내부 승인" : "검토 중"}</span>
      </button>)}
    </div>
    <div className="doc-body"><div className="doc-readable">
      <h2>Steam 출시 보좌</h2>
      {error && <p role="alert">{error}</p>}
      {!candidate && <p>작업 PC에서 ZIP을 보관한 Windows 빌드를 선택하세요.</p>}
      {candidate && <>
        <p>빌드 <code>{candidate.build.buildGuid}</code> · 개정 {candidate.revision}</p>
        <p>{candidate.buildLinked ? "ZIP 대조 " + localDate(candidate.verifiedAt) : "이 프로젝트의 빌드 ZIP 연결 필요"} · <code>{candidate.build.bundle.sha256}</code></p>
        {candidate.buildLinked && <a className="btn small" href={"/api/build-workers?" + new URLSearchParams({ project, download: candidate.build.jobId })}>Windows ZIP</a>}
        <button type="button" className="btn small" disabled={busy} onClick={() => void refreshCandidate()}>최신 출시 근거 확인</button>
        <ReleaseReport key={candidate.id + "/" + candidate.revision} url={endpoint + "&download=" + encodeURIComponent(candidate.id)} label="검토 보고서"
          reviewKey={candidate.checks.find(check => check.id === "rights")?.assetReviewKey} />
        <details className="orch-card card-output" open>
          <summary>Steam AppID·지역·일정·AI 사용</summary>
          <fieldset className="knowledge-form" disabled={busy}>
            <label>Steam AppID <input className="model-select" aria-label="Steam AppID" inputMode="numeric" value={scope.appId} onChange={event => update("appId", event.target.value)} /></label>
            <label>배포 지역 <input className="model-select" aria-label="배포 지역" placeholder="GLOBAL 또는 KR,DE" value={scope.regions} onChange={event => update("regions", event.target.value)} /></label>
            <label>초기 타이틀 대기 적용
              <select className="model-select" aria-label="초기 타이틀 대기 적용" value={scope.account} onChange={event => update("account", event.target.value as SteamScope["account"])}>
                <option value="unknown">확인 전</option><option value="initial">적용</option><option value="other">적용 없음 확인</option>
              </select>
            </label>
            {([["feePaidAt", "앱 수수료 결제"], ["comingSoonAt", "Coming Soon 공개"], ["plannedAt", "공개 예정"]] as const).map(([key, name]) =>
              <label key={key}>{name} · KST <input className="model-select" aria-label={name + " KST"} type="datetime-local" value={scope[key]} onChange={event => update(key, event.target.value)} /></label>)}
            <label>사전 생성 AI 콘텐츠 <select className="model-select" aria-label="사전 생성 AI 콘텐츠" value={scope.preGenerated}
              onChange={event => update("preGenerated", event.target.value as SteamScope["preGenerated"])}>{aiOptions}</select></label>
            {originNote && <p role="status">{originNote}</p>}
            <label>게임 실행 중 생성 AI <select className="model-select" aria-label="게임 실행 중 생성 AI" value={scope.liveGenerated}
              onChange={event => update("liveGenerated", event.target.value as SteamScope["liveGenerated"])}>{aiOptions}</select></label>
            {conflicts.map(key => <fieldset key={key}>
              <legend>{scopeLabels[key]} 변경 충돌</legend>
              <button type="button" className="btn small" onClick={() => {
                update(key, scopeBase.scope[key]); setConflicts(keys => keys.filter(item => item !== key));
              }}>팀 저장값 사용 · {scopeValue(scopeBase.scope[key])}</button>
              <button type="button" className="btn small" onClick={() => setConflicts(keys => keys.filter(item => item !== key))}>
                내 편집값 사용 · {scopeValue(scope[key])}</button>
            </fieldset>)}
            <button className="btn small" disabled={busy || conflicts.length > 0} onClick={() => void act("scope", { scope })}>출시 범위 저장</button>
          </fieldset>
        </details>
        {candidate.minimumReleaseAt !== null && <p>저장된 일정 기준 최소 공개 시점 · {localDate(candidate.minimumReleaseAt)}</p>}
        <p>이 빌드의 직접 플레이 {direct}건 · 자동 검증 {automated}건{" "}
          <button className="btn small" onClick={onOpenPlaytests}>플레이테스트 열기</button></p>
        <PackedAssetsReview project={project} key={candidate.id} assets={candidate.assets} />
        <CombatProofPanel key={project + "/" + candidate.id} candidate={candidate} />
        {candidate.outsidePlaytestStatus && <p>{candidate.outsidePlaytestStatus}</p>}
        <h3>출시 검토</h3>
        <label>검토자 <input className="model-select" aria-label="Steam 검토자" value={reviewer} maxLength={64} onChange={event => setReviewer(event.target.value)} /></label>
        <SteamDesignPanel key={`design-${candidate.id}`} candidate={candidate} endpoint={endpoint} busy={busy}
          refresh={() => { setError(""); void load().catch((failure: Error) => setError(failure.message)); }}
          review={fields => void act("design-review", fields)} />
        {candidate.checks.map(check => <RuleCard key={candidate.id + check.id} check={check} candidate={candidate} busy={busy}
          pendingFields={steamScopeFieldsByRule[check.id].filter(key => pendingFields.includes(key)).map(key => scopeLabels[key])}
          onReview={(rule, verdict, reference, playtestId) => void act("review", { rule, verdict, reference, playtestId, assetReviewKey: check.assetReviewKey })} />)}
        <section className="knowledge-form">
          <h3>팀 내부 승인</h3>
          <p>{pendingFields.length ? "내부 승인 전에 출시 범위를 저장하세요 · " + pendingFields.map(key => scopeLabels[key]).join(", ") : candidate.localApprovalCurrent ? "현재 개정 내부 승인 기록됨" : candidate.readyForApproval ? "담당자 승인을 기록할 수 있습니다." : "빌드와 남은 검토를 먼저 확인하세요."}</p>
          {candidate.approvals.length > 0 && <details><summary>이전 승인 이력</summary><ul>{candidate.approvals.map((approval, index) =>
            <li key={index}>개정 {approval.revision} · {approval.reviewer} · {localDate(approval.at)} · {approval.note}</li>)}</ul></details>}
          <label>승인 근거<textarea className="model-select" aria-label="Steam 승인 근거" value={approvalNote} maxLength={1200} onChange={event => setApprovalNote(event.target.value)} /></label>
          <button className="btn small primary" disabled={busy || pendingFields.length > 0 || !candidate.readyForApproval || !approvalNote.trim()}
            onClick={() => void act("approve", { note: approvalNote })}>내부 승인 기록</button>
        </section>
        <SteamOperationsPanel key={candidate.id} endpoint={endpoint} project={project} candidate={candidate} candidates={dashboard.candidates} />
      </>}
    </div></div>
  </div>;
}
