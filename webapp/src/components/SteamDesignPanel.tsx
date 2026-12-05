import { designDifference } from "../../shared/design-difference";
import { useState } from "react";
import { BATTLE_BALANCE_ASSET, BATTLE_BALANCE_FILE, STEAM_DESIGN_LABELS, type SteamDesignReview } from "../../shared/steam-design";
import type { SteamCandidateView } from "../../shared/steam-release";

export function SteamDesignPanel({ candidate, endpoint, busy, refresh, review }: {
  candidate: SteamCandidateView;
  endpoint: string;
  busy: boolean;
  refresh: () => void;
  review: (fields: { mode: SteamDesignReview["mode"]; note: string; gddSha256: string; balanceSha256: string }) => void;
}) {
  const [mode, setMode] = useState<"" | SteamDesignReview["mode"]>("");
  const [note, setNote] = useState("");
  const design = candidate.design;
  if (design.state === "legacy") return null;

  const document = (kind: "gdd" | "balance", query: Record<string, string>) => endpoint + "&" + new URLSearchParams({ design: candidate.id, document: kind, ...query });
  return <details className="orch-card card-output">
    <summary>검토한 기획·전투 밸런스 · {STEAM_DESIGN_LABELS[design.state]}</summary>
    <p role="status">{STEAM_DESIGN_LABELS[design.state]}</p>
    {design.state === "mismatch" && <p>수치가 같아도 공백이나 줄바꿈이 다르면 파일이 일치하지 않습니다. 아래에서 현재 밸런스 JSON을 내려받아 Unity 원본과 비교하세요. 현재 설정을 쓰려면 내려받은 파일을 그대로 적용한 뒤 다시 빌드하세요.</p>}
    <p>마스터 GDD와 데이터 탭의 <code>{BATTLE_BALANCE_FILE}</code>을 확인합니다. 밸런스 파일은 Unity 수록 목록의 <code>{BATTLE_BALANCE_ASSET}</code>과 대조합니다.</p>
    {design.balance && <p>압력파 {design.balance.pressureWindupTicks}틱 · 증기 예고 {design.balance.ventWarningTicks}틱</p>}
    <div className="knowledge-actions">
      <button type="button" className="btn small" disabled={busy} onClick={refresh}>설계 자료 새로고침</button>
      {design.gddSha256 && <a className="btn small" download href={document("gdd", { source: "current", sha256: design.gddSha256 })}>현재 기획서 내려받기</a>}
      {design.balanceSha256 && <a className="btn small" download href={document("balance", { source: "current", sha256: design.balanceSha256 })}>현재 밸런스 JSON 내려받기</a>}
    </div>
    {design.gddSha256 && <p>현재 GDD SHA-256 <code className="deliver-path">{design.gddSha256}</code></p>}
    {design.balanceSha256 && <p>현재 밸런스 SHA-256 <code className="deliver-path">{design.balanceSha256}</code></p>}
    {design.packedSha256 && <p>수록 밸런스 SHA-256 <code className="deliver-path">{design.packedSha256}</code></p>}
    {design.canReview && <div className="knowledge-form">
      <label>설계 기록 유형 <select className="model-select" aria-label="설계 기록 유형" value={mode} disabled={busy}
        onChange={event => setMode(event.target.value as typeof mode)}>
        <option value="">유형 선택</option><option value="team">팀 확인</option><option value="test">기능 시험</option>
      </select></label>
      <label>설계 검토 근거 <textarea aria-label="설계 검토 근거" maxLength={1200} className="model-select" value={note} disabled={busy}
        onChange={event => setNote(event.target.value)} /></label>
      <button type="button" className="btn small" disabled={busy || !mode || !note.trim()}
        onClick={() => {
          if (mode && design.gddSha256 && design.balanceSha256) review({ mode, note, gddSha256: design.gddSha256, balanceSha256: design.balanceSha256 });
        }}>설계 원본과 검토 기록 저장</button>
    </div>}
    {!!candidate.designReviews?.length && <details>
      <summary>이전 설계 검토와 원본</summary>
      <ul>{candidate.designReviews.slice().reverse().map(item => <li key={item.id}>
        <p>{item.mode === "team" ? "팀 확인" : "기능 시험"} · {item.reviewer} · {new Date(item.at).toLocaleString("ko-KR")}</p>
        <p>{item.note}</p>
        {design.balanceSha256 && <p>현재 전투 밸런스 파일 · {item.balanceSha256 === design.balanceSha256 ? "검토 당시와 일치" : "변경됨"}</p>}
        {design.gddSha256 && item.gddSha256 !== design.gddSha256 && <GddComparison key={candidate.id + item.id + design.gddSha256}
          previous={document("gdd", { review: item.id })} current={document("gdd", { source: "current", sha256: design.gddSha256 })} />}
        <a className="btn small" download href={document("gdd", { review: item.id })}>검토 당시 GDD 내려받기</a>{" "}
        <a className="btn small" download href={document("balance", { review: item.id })}>검토 당시 밸런스 내려받기</a>
      </li>)}</ul>
    </details>}
  </details>;
}


function GddComparison({ previous, current }: { previous: string; current: string }) {
  const [result, setResult] = useState<ReturnType<typeof designDifference>>(null);
  const [status, setStatus] = useState("");
  async function compare() {
    setStatus("원본 읽는 중");
    try {
      const contents = await Promise.all([previous, current].map(async url => {
        const response = await fetch(url);
        if (!response.ok) throw new Error("원본을 확인할 수 없습니다. 설계 자료를 새로고침하세요.");
        return response.text();
      }));
      const difference = designDifference(contents[0], contents[1]);
      setResult(difference);
      setStatus(difference ? "" : "표시할 본문 차이가 없습니다. 줄바꿈 형식과 파일 인코딩을 확인하세요.");
    } catch (error) { setResult(null); setStatus(error instanceof Error ? error.message : "원본 읽기 실패"); }
  }
  return <div>
    <button type="button" className="btn small" disabled={status === "원본 읽는 중"} onClick={() => void compare()}>기획서 변경 내용 보기</button>
    <span role="status">{status}</span>
    {result && <div><p>첫 변경 위치 · {result.line}행</p><p>검토 당시 발췌</p><pre>{result.before}</pre><p>현재 발췌</p><pre>{result.after}</pre></div>}
  </div>;
}
