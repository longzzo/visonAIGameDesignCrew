import {draftScript} from "./document-draft.ts";
import {tableScript} from "./document-table.ts";
export const documentPage = `<!doctype html>
<html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>비전엔진 · 공동 편집</title>
<style nonce="__NONCE__">
body{background:#101827;color:#edf3ff;font:16px/1.6 system-ui;max-width:960px;margin:auto;padding:20px;overflow-wrap:anywhere}
h1{font-size:24px}textarea,fieldset,button{border:1px solid #788aa6;border-radius:10px;padding:12px;box-sizing:border-box;min-width:0;background:#202e46;color:inherit;font:inherit}
textarea{width:100%;height:50vh}button{background:#185599;cursor:pointer}button:disabled{background:#374151}
label{display:block;white-space:pre-wrap;max-height:280px;overflow:auto}#notice{color:#ffdd91}
table{width:100%;table-layout:fixed;border-collapse:collapse}td,th{border-bottom:1px solid #728197;text-align:left;padding:6px}
td input,meter{width:100%;box-sizing:border-box;display:block;font:inherit}input[aria-invalid=true]{outline:3px solid #fb967c}
#grid{max-height:38vh;overflow:auto}thead{position:sticky;top:0;background:#203450}
#grid:not([hidden])~textarea{height:20vh}#preview{color:#9de7df}
</style>
<h1 id="title">공유 문서</h1><p id="info"></p>
<section id="grid" hidden aria-label="수치 편집"><table><thead><tr><th>항목</th><th>시작 값</th><th>현재 값</th><th>변화량</th></tr></thead><tbody id="rows"></tbody></table></section>
<p id="preview" aria-live="polite"></p><label for="editor">문서 원문</label>
<textarea id="editor" aria-label="문서 내용" readonly></textarea>
<section id="recovery" hidden><label><input type="checkbox" id="keep"> 이 탭에서 새로고침 후 초안 복구</label>
<small>암호화해 이 탭에 보관합니다. 같은 초대로 만료 전에 재접속해야 합니다. 탭을 닫으면 사라질 수 있습니다. 선택을 끄면 복구본이 삭제됩니다.</small></section>
<div role="status" id="draftNote"></div>
<p role="status" id="notice">초대를 확인 중입니다.</p><div id="diff"></div>
<button id="save" hidden>저장</button> <button id="retry">최신 변경 확인</button>
<script nonce="__NONCE__">
const $=id=>document.getElementById(id), editor=$("editor"), save=$("save"), diff=$("diff");
const token=location.hash.slice(1);
let current,dirty=false,busy=false,decision;
const say=s=>$("notice").textContent=s;
function clear(){decision=undefined;diff.replaceChildren()}
${tableScript}
${draftScript}
editor.oninput=()=>{dirty=true;table();clear();backup();say("미저장 초안 · 저장할 때 동료의 수정과 대조합니다.")};
window.onbeforeunload=e=>{if(dirty)e.preventDefault()};
window.onhashchange=()=>{if(!dirty)location.reload();else say("이 탭은 기존 초대에 연결되어 있습니다. 새 초대는 다른 탭에서 열어 주세요.")};
function conflicts(data){
 clear();say(data.error);
 if(!data.conflicts.length)return;
 decision={conflictVersion:data.currentVersion,choices:Object.create(null)};
 data.conflicts.forEach((c,i)=>{
  const box=document.createElement("fieldset"),title=document.createElement("legend");
  title.textContent=c.title||c.path;box.append(title);
  for(const [key,name] of [["saved","동료가 저장한 값"],["mine","내 편집 값"]]){
   const label=document.createElement("label"),input=document.createElement("input");
   input.type="radio";input.name="choice"+i;input.onchange=()=>decision.choices[c.key]=key;
   label.append(input,name+" · "+c[key]);box.append(label);
  }
  diff.append(box);
 });
}
async function update(write=false){
 if(busy)return;
 if(write&&invalid)return say("표의 입력값을 확인하세요.");

 if(write && decision && Object.keys(decision.choices).length!==diff.children.length)return say("각 항목에서 적용할 값을 선택하세요.");
 busy=true;save.disabled=true;if(write){grid.inert=true;editor.readOnly=true;diff.inert=true}
 try{
  const body=write?{base:current.content,signature:current.signature,content:editor.value,...decision}:{};
  const response=await fetch(write?"/save":"/read",{method:"POST",redirect:"error",headers:{Authorization:"Bearer "+token},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
  const data=await response.json();
  if(response.status===403){clearInterval(timer);removeDraft();key=undefined;keep.checked=false;$("recovery").hidden=true;current=undefined;save.hidden=true;return say("접근할 수 없습니다. 초안이 있다면 복사한 뒤 새 초대를 요청하세요.")}
  if(response.status===409)return conflicts(data);
  if(!response.ok)return say(data.error);
  if(!write && dirty){
    if(data.version!==(decision?.conflictVersion??current?.version))say("다른 수정이 저장됐습니다. 저장을 누르면 최신 버전과 다시 대조합니다.");
    return;
  }
  const first=!current;
  if(write)removeDraft();
  if(write || data.version!==current?.version){editor.value=data.content;current=data;table()}
  dirty=false;current=data;clear();
  $("title").textContent=data.project+" / "+data.file;
  $("info").textContent=data.name+" · "+(data.edit?"편집 가능":"열람 전용")+" · "+new Date(data.expires).toLocaleTimeString()+" 만료";
  save.hidden=!data.edit;
  say(data.lastSaved?"이 초대의 마지막 저장 · "+new Date(data.lastSaved).toLocaleTimeString():"최신 저장본 · 변경 사항은 자동으로 확인합니다.");
  if(first){
   grid.inert=true;editor.readOnly=true;
   await restoreDraft(data);
   editor.readOnly=!current.edit;
  }
 }catch{say("연결을 확인하세요. 초안은 이 탭에 남아 있습니다.")}
 finally{busy=false;grid.inert=!current;editor.readOnly=!current?.edit||(!write&&editor.readOnly&&invalid);save.disabled=false;diff.inert=false}
}
save.onclick=()=>update(true);$("retry").onclick=()=>update();
let timer;busy=true;
prepareDraft().catch(()=>{draftNote.textContent="이 브라우저에서는 초안 복구를 사용할 수 없습니다."}).finally(()=>{
 busy=false;timer=setInterval(()=>{if(!document.hidden)update()},5000);update()
});
</script></html>`;
