import { useLayoutEffect, useRef, useState } from "react";

type Frame = "A" | "B";
type Images = Partial<Record<Frame, HTMLImageElement | null>>;
type Metrics = { range: number; edges: number };

export function regionMetrics(data: Uint8ClampedArray, width: number): Metrics {
  let low=255, high=0, edges=0;
  const edge = (a:number,b:number) => Math.max(Math.abs(data[a]-data[b]),
    Math.abs(data[a+1]-data[b+1]), Math.abs(data[a+2]-data[b+2])) >= 16;
  for(let p=0;p<data.length;p+=4) {
    if(data[p+3]!==255) throw Error("투명한 영역은 배경에 따라 달라져 측정하지 않습니다.");
    const y=Math.round(0.299*data[p]+0.587*data[p+1]+0.114*data[p+2]);
    low=Math.min(low,y);high=Math.max(high,y);
    if(p%(4*width) && edge(p,p-4)) edges++;
    if(p>=4*width && edge(p,p-4*width)) edges++;
  }
  return {range:high-low,edges};
}
export function regionLoss(a:Metrics,b:Metrics) {
  return [a.range>=32 && b.range<=a.range/4 ? "명암" : "",
    a.edges>=8 && b.edges<=a.edges/4 ? "윤곽" : ""].filter(Boolean).join("·");
}
export function RegionReview({images,x,y,notes,append}:{
  images:Images;x:number;y:number;notes:string;append:(value:string)=>void
}) {
  const canvases=useRef<Partial<Record<Frame,HTMLCanvasElement|null>>>({});
  const [size,setSize]=useState(2);
  const [result,setResult]=useState<{info:string;warning:string}>();
  const [error,setError]=useState("");
  useLayoutEffect(()=>{
    const {A,B}=images;
    function update() {
      setResult(undefined);setError("");
      try {
        if(!A?.naturalWidth || !B?.naturalWidth) throw Error("두 캡처를 불러와야 비교할 수 있습니다.");
        if(A.naturalWidth!==B.naturalWidth || A.naturalHeight!==B.naturalHeight) throw Error("캡처 해상도가 다릅니다.");
        const w=Math.min(96*size,A.naturalWidth),h=Math.min(36*size,A.naturalHeight);
        const offset=(pos:number,max:number,n:number)=>Math.max(0,Math.min(max-n,Math.round(pos*max-n/2)));
        const l=offset(x,A.naturalWidth,w), t=offset(y,A.naturalHeight,h);
        function measure(side:Frame,img:HTMLImageElement) {
          const canvas=canvases.current[side]!;
          canvas.width=w;canvas.height=h;
          const ctx=canvas.getContext("2d",{willReadFrequently:true})!;
          ctx.drawImage(img,l,t,w,h,0,0,w,h);
          return regionMetrics(ctx.getImageData(0,0,w,h).data,w);
        }
        const a=measure("A",A),b=measure("B",B),loss=regionLoss(a,b);
        setResult({info:`A → B · 좌상단 (${l}, ${t}) · ${w}×${h}px · 밝기 폭 ${a.range} → ${b.range} · 경계 쌍 ${a.edges} → ${b.edges}`,
          warning:loss ? loss+" 감소 경고 · B에서 표시가 사라지거나 이동했는지 확인하세요." : ""});
      } catch(e){setError(e instanceof Error?e.message:"화면을 비교하지 못했습니다.");}
    }
    update();
    for(const img of [A,B]) img?.addEventListener("load",update);
    return ()=>{for(const img of [A,B]) img?.removeEventListener("load",update);};
  },[images,x,y,size]);
  const line=result && [result.info,result.warning].filter(Boolean).join(" · ");
  const next=[notes,line].filter(Boolean).join("\n");
  return <fieldset>
    <legend>선택 위치의 명암·윤곽 비교</legend>
    <label>영역 크기 <select value={size} onChange={e=>setSize(Number(e.target.value))}>
      <option value={1}>작게</option><option value={2}>보통</option><option value={3}>크게</option>
    </select></label>
    <div hidden={!result}>{(["A","B"] as const).map(side=><span key={side}> {side} <canvas
      aria-label={side+" 선택 영역"} ref={node=>{canvases.current[side]=node}} className="max-w-full"/> </span>)}</div>
    <p role="status">{error || result?.info}</p>
    {result && <p role="status"><strong>{result.warning || "이 영역에서 경고 기준에 해당하는 감소는 없습니다."}</strong></p>}
    <details><summary>경고 기준과 한계</summary>
      <p>밝기 폭은 최댓값과 최솟값의 차이입니다. 경계 쌍은 가로·세로로 이웃한 픽셀 중 RGB 채널 차이가 하나라도 16 이상인 쌍입니다. A의 밝기 폭이 32 이상이거나 경계 쌍이 8개 이상일 때 해당 값이 B에서 75% 이상 줄면 알립니다. 배경과 위치 변화도 영향을 줍니다. 기호의 의미와 품질은 사람이 판단합니다.</p>
    </details>
    {next.length>1200 && <p>기존 메모를 줄이면 측정값을 덧붙일 수 있습니다.</p>}
    <button type="button" className="btn small" disabled={!line||notes.includes(line)||next.length>1200}
      onClick={()=>append(next)}>측정값을 메모에 추가</button>
  </fieldset>;
}
