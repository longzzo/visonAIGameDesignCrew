import { useMemo, useState } from "react";
import type { HandoffItem, HandoffRecord } from "../../server/handoff-store.mjs";

type Line = {messageId:string; line:number; text:string};
const labels = ["인용 없음", "초안에만 있음", "선택됨"];
export function auditLines(messages: {id:string;role:string;text:string}[], items: Pick<HandoffItem,"source"|"id">[], selected: string[], all: boolean) {
  const refs = new Map<string,number>();
  const picked = new Set(selected);
  for (const item of items) {
    const key = item.source.messageId + ":" + item.source.line;
    refs.set(key, picked.has(item.id) ? 2 : refs.get(key) ?? 1);
  }
  const rows: (Line & {status:number;role:string})[] = [], counts = [0,0,0];
  for (const m of messages) {
    if (!all && m.role !== "user" && m.role !== "unknown") continue;
    m.text.split(/\r?\n/).forEach((text,i) => {
      if (!text.trim()) return;
      const line = i+1, status = refs.get(m.id+":"+line) ?? 0;
      counts[status]++;
      rows.push({messageId:m.id,line,text,role:m.role,status});
    });
  }
  return {rows,counts};
}

export function HandoffCoverage({record,items,selected,disabled,restore}:{
  record:HandoffRecord;items:HandoffItem[];selected:string[];disabled:boolean;restore:(line:Line)=>void
}) {
  const [open,setOpen]=useState(false), [all,setAll]=useState(false);
  const [filter,setFilter]=useState(0), [query,setQuery]=useState(""), [page,setPage]=useState(0);
  const audit=useMemo(()=>open ? auditLines(record.source.messages,items,selected,all) : null,
    [open,record.source.messages,items,selected,all]);
  const matches=useMemo(()=>{
    const q=query.trim().toLowerCase();
    return audit?.rows.filter(r=>r.status===filter && (!q || r.text.toLowerCase().includes(q))) ?? [];
  },[audit,filter,query]);
  const pages=Math.ceil(matches.length/10), current=Math.max(0,Math.min(page,pages-1));
  return <details onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>인계에서 빠진 원문 찾기</summary>
    {audit && <>
      <p>사용자와 화자 미상 원문의 빈 줄을 제외하고 집계합니다. 한 줄에 여러 지시가 있다면 선택한 항목에 모두 담겼는지 직접 확인하세요.</p>
      <label><input type="checkbox" checked={all} onChange={e=>{setAll(e.target.checked);setPage(0)}}/> AI·도구·시스템 발화도 포함</label>
      <p>{labels.map((label,i)=>label+" "+audit.counts[i]+"줄").join(" · ")}</p>
      <label>인용 상태<select value={filter} onChange={e=>{setFilter(Number(e.target.value));setPage(0)}}>
        {labels.map((label,i)=><option key={i} value={i}>{label}</option>)}
      </select></label>
      <label>원문 검색<input className="onb-key" type="search" value={query} onChange={e=>{setQuery(e.target.value);setPage(0)}}/></label>
      <p role="status">검색 결과 {matches.length}줄{pages>1 && " · "+(current+1)+"/"+pages+"쪽"}</p>
      {items.length>=100 && record.status==="draft" && <p>초안 한도 100개입니다. 다른 항목을 제외한 뒤 복원하세요.</p>}
      {matches.slice(current*10,current*10+10).map(r=><div key={r.messageId+":"+r.line}>
        <b>{r.messageId} · {r.line}줄 · {r.role}</b>
        <pre className="ds-result">{r.text}</pre>
        {!r.status && record.status==="draft" && <button type="button" className="btn small" disabled={disabled || items.length>=100}
          onClick={()=>restore(r)}>{r.text.trim().length>4000 ? "출처만 추가 · 직접 요약 필요" : "이 줄을 초안에 복원"}</button>}
      </div>)}
      {pages>1 && <p><button type="button" className="btn small" disabled={!current} onClick={()=>setPage(current-1)}>이전 10줄</button>
        <button type="button" className="btn small" disabled={current+1>=pages} onClick={()=>setPage(current+1)}>다음 10줄</button></p>}
    </>}
  </details>;
}
