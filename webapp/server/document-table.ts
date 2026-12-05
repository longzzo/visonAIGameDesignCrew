import { BATTLE_TICKS, BATTLE_BALANCE_FILE } from "../shared/steam-design.ts";

export const tableScript = "const ticks="+JSON.stringify(BATTLE_TICKS)+",battleFile="+JSON.stringify(BATTLE_BALANCE_FILE)+";"+String.raw`
const grid=$("grid"),rows=$("rows"),preview=$("preview");
let invalid=false;
const numeric=/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
function cells(text,file){
 const found=[];
 const add=(key,value,offset)=>{
   if(numeric.test(value)&&Number.isFinite(Number(value)))found.push({key,value,offset});
 };
 if(/\.json$/i.test(file)){
  JSON.parse(text);
  const tokens=text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[^\s{}\[\],:"]+|[{}\[\],:]/g);
  const next=()=>tokens.next().value;
  function visit(token,path){
   if(path.length>64)throw Error();
   const object=token[0]==="{";
   if(!object&&token[0]!=="["){
    if(file!==battleFile || (path.length===1&&["pressureWindupTicks","ventWarningTicks"].includes(path[0])))add(path,token[0],token.index);
    return;
   }
   let index=0;
   const keys=new Set();
   for(let t=next();t[0]!=="}"&&t[0]!=="]";t=next()){
    if(t[0]===",")continue;
    const name=object?JSON.parse(t[0]):String(index++);
    if(keys.has(name))throw Error();
    keys.add(name);
    if(object){next();t=next()}
    visit(t,[...path,name]);
   }
  }
  visit(next(),[]);
 }else if(/\.csv$/i.test(file)){
  const headers=[],pattern=/("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\r|\n|$)/y;
  let row=1,col=0;
  while(pattern.lastIndex<text.length){
   const m=pattern.exec(text);
   if(!m)throw Error();
   const quoted=m[1][0]==='"',value=quoted?m[1].slice(1,-1).replace(/""/g,'"'):m[1];
   if(row===1)headers.push(value);
   else add([row+"행",(col+1)+"열 "+(headers[col]||"")],value,m.index+Number(quoted));
   if(m[2]!==","){row++;col=0}else col++;
  }
 }
 return found;
}
function table(){
 rows.replaceChildren();invalid=false;grid.hidden=true;preview.textContent="";
 if(!current||current.file==="GDD.md")return;
 if(Math.max(editor.value.length,current.content.length)>128000){preview.textContent="큰 파일은 원문에서 편집하세요.";return}
 const original=editor.value,battle=current.file===battleFile;
 let all,base;
 try{all=cells(original,current.file);base=new Map(cells(current.content,current.file).map(c=>[JSON.stringify(c.key),c.value]))}
 catch{preview.textContent="표를 만들 수 없습니다. 원문 형식을 확인하세요.";return}
 if(!all.length)return;
 grid.hidden=false;
 const inputs=all.slice(0,120).map(c=>{
  const tr=rows.insertRow(),input=document.createElement("input"),bar=document.createElement("meter");
  const name=battle?(c.key[0]==="pressureWindupTicks"?"압력파":"증기 분출"):c.key.join(" / ")||"값";
  const start=base.get(JSON.stringify(c.key));
  tr.insertCell().textContent=name;tr.insertCell().textContent=start??"추가";
  input.type="text";input.inputMode="decimal";input.value=c.value;input.readOnly=!current.edit;
  input.setAttribute("aria-label",name);tr.insertCell().append(input);
  const delta=tr.insertCell();
  if(battle){bar.max=ticks.max;bar.setAttribute("aria-label",name+" 예고 시간");tr.cells[0].append(bar)}
  input.oninput=()=>{refresh(true);backup()};
  return {c,input,bar,delta,start};
 });
 function refresh(changed){
  invalid=false;
  let text="",offset=0;
  for(const {c,input,bar,delta,start} of inputs){
    const v=input.value,n=Number(v);
    const bad=!numeric.test(v)||!Number.isFinite(n)||(battle&&(!Number.isInteger(n)||n<ticks.min||n>ticks.max));
    invalid ||= bad;input.setAttribute("aria-invalid",String(bad));
    const d=n-Number(start);
    delta.textContent=bad?"값 확인":start===undefined?"추가":!Number.isSafeInteger(Math.trunc(n))||!Number.isSafeInteger(Math.trunc(Number(start)))?"원문 비교":(d>0?"+":"")+Number(d.toPrecision(10));
    if(battle){bar.value=bad?0:n;if(!bad)delta.textContent+=" · "+(n/ticks.perSecond).toFixed(3)+"초"}
    text+=original.slice(offset,c.offset)+v;offset=c.offset+c.value.length;
  }
  if(changed){dirty=true;clear();say("내 미리보기 · 저장한 뒤 팀에 공유됩니다.")}
  editor.readOnly=(changed&&invalid)||!current.edit;
  if(invalid){preview.textContent=battle?ticks.min+"~"+ticks.max+" 사이의 정수를 입력하세요.":"표에서 잘못된 숫자를 수정하세요.";return}
  if(changed)editor.value=text+original.slice(offset);
  preview.textContent=all.length>120?"처음 120개 수치만 표시합니다. 나머지는 원문에서 편집하세요.":"변화량은 편집 시작 시점과 비교합니다.";
  if(battle&&inputs.length===2){
   const b=JSON.parse(editor.value),gap=b.ventWarningTicks-b.pressureWindupTicks;
   preview.textContent="동시 예고 기준 · "+(gap===0?"동시 발동":(gap>0?"압력파":"증기 분출")+" 먼저 · "+Math.abs(gap)+"틱 간격")+" · 초당 "+ticks.perSecond+"틱";
  }
 }
 refresh(false);
}
`;
