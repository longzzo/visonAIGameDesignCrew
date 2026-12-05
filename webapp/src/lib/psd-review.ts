import type {AssetEditableSource} from "../../server/asset-store.mjs";
type Parsed=Extract<AssetEditableSource["psd"],{state:"parsed"}>;
type Layer=Parsed["layers"][number];

export type PsdSource=Pick<AssetEditableSource,"name"|"bytes"|"sha256"|"psd">;

export function psdSummary(source?:PsdSource){
  if(!source?.name.toLowerCase().endsWith(".psd"))return "";
  const p=source.psd;
  return p?.state!=="parsed"?"PSD 레이어 구조 미확인":
    p.width+"×"+p.height+" · "+(p.count?"레이어 "+p.count+"개":"별도 레이어 없음")+" · 그룹 "+p.groups+"개";
}

export function compareLayers(after:Parsed,before?:Parsed){
  function index(items:Layer[]){
    const map=new Map<string,Layer[]>();
    items.forEach(item=>{
      const key=item.id===undefined?"이름 "+item.name:"ID "+item.id;
      const list=map.get(key)??[];list.push(item);map.set(key,list);
    });
    return map;
  }
  const a=index(after.layers),b=index(before?.layers??[]);
  const rows:{item:Layer;change:string;prior?:Layer}[]=[];
  for(const key of new Set([...a.keys(),...b.keys()])){
    const now=a.get(key)??[],prior=b.get(key)??[];
    const ambiguous=now.length>1||prior.length>1;
    for(const item of now.length?now:prior){
      const change=!before?"기준 없음":ambiguous?"중복 · 비교 보류":!now.length?"기준에만 있음":!prior.length?"현재에만 있음":
        item.hash===prior[0].hash?"기록 동일":"기록 변경";
      rows.push({item,change,prior:!ambiguous && now.length ? prior[0] : undefined});
    }
  }
  return rows;
}
