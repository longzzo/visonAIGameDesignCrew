import {useEffect,useRef,useState} from "react";
import {useVE} from "../store";
import type {AssetSummary} from "../../server/asset-summary.mjs";
import {assetTransitions,openAssetResult,type AssetNotice} from "../lib/asset-activity";
import {notify} from "../lib/notify";
/** 이 앱 세션에서 방문한 프로젝트의 저장 결과만 조회한다. 외부 생성 큐를 수집하지 않는다. */
export function AssetActivity(){
  const project=useVE(state=>state.activeProject),previous=useRef(new Map<string,AssetSummary>()),watched=useRef(new Set<string>());
  const [notices,setNotices]=useState<AssetNotice[]>([]),[error,setError]=useState("");
  useEffect(()=>{
    if(!project)return;watched.current.add(project);
    const controller=new AbortController();let loading=false;
    const poll=async()=>{
      if(loading)return;loading=true;let failed=false;
      try{
        const known=new Set(useVE.getState().projects.map(item=>item.id));
        for(const id of [...watched.current]){
          if(id!==project&&!known.has(id)){watched.current.delete(id);continue;}
          try{
            const response=await fetch(`/api/asset-pipeline?project=${encodeURIComponent(id)}`,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])});
            const result=await response.json();if(!response.ok||!result.ok||!Array.isArray(result.records))throw new Error("에셋 조회 실패");
            if(controller.signal.aborted)return;
            for(const notice of assetTransitions(previous.current,result.records)){
              const item=notice.asset;
              setNotices(values=>[notice,...values.filter(value=>value.asset.project!==item.project||value.asset.id!==item.id)].slice(0,3));
              void notify(`에셋 결과 · ${item.title}`,notice.message,{tag:`asset-${item.project}-${item.id}`,onClick:()=>openAssetResult(item.project,item.id)});
            }
          }catch{if(!controller.signal.aborted)failed=true;}
        }
        if(!controller.signal.aborted)setError(failed?"일부 에셋 상태를 확인하지 못했습니다. 아트 보관함에서 다시 확인하세요.":"");
      }finally{loading=false;}
    };
    void poll();const timer=setInterval(()=>void poll(),5000);return()=>{controller.abort();clearInterval(timer);};
  },[project]);
  return <>{error&&<div className="app-banner warn" role="status">{error}</div>}{notices.map(notice=><div className="app-banner" role="status" key={`${notice.asset.project}/${notice.asset.id}`}>
    <b>{notice.asset.title}</b>{" "}<span>{notice.message}</span>{" "}<button className="btn small" onClick={()=>openAssetResult(notice.asset.project,notice.asset.id)}>해당 에셋 결과 열기</button>{" "}
    <button className="btn tiny" aria-label={`${notice.asset.title} 에셋 알림 닫기`} onClick={()=>setNotices(values=>values.filter(value=>value!==notice))}>닫기</button>
  </div>)}</>;
}
