export const draftScript = String.raw`
const keep=$("keep"),draftNote=$("draftNote"),prefix="ve-doc-draft:",encoder=new TextEncoder();
let draftId,key,sequence=0;
function removeDraft(){
 sequence++;
 if(!draftId)return;
 try{sessionStorage.removeItem(draftId);draftNote.textContent=""}
 catch{draftNote.textContent="복구본 삭제 실패 · 브라우저의 사이트 데이터를 확인하세요."}
}
function base64(bytes){
 let s="";
 for(let i=0;i<bytes.length;i+=16384)s+=String.fromCharCode(...bytes.subarray(i,i+16384));
 return btoa(s);
}
async function backup(){
 if(!keep.checked||!key||!current||!dirty)return;
 if(invalid){draftNote.textContent="표의 잘못된 수치는 복구되지 않습니다.";return}
 const job=++sequence,expires=current.expires;
 draftNote.textContent="초안 복구본을 만드는 중입니다.";
 try{
  const payload={base:current.content,signature:current.signature,version:current.version,text:editor.value};
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,encoder.encode(JSON.stringify(payload)));
  if(job!==sequence||!keep.checked)return;
  sessionStorage.setItem(draftId,JSON.stringify({expires,iv:[...iv],payload:base64(new Uint8Array(encrypted))}));
  if(!invalid)draftNote.textContent="복구본 보관됨 · 팀에는 아직 저장되지 않았습니다.";
 }catch{
  if(job===sequence)draftNote.textContent="최신 초안 보관 실패 · 이 탭을 닫기 전에 원문을 복사하세요.";
 }
}
keep.onchange=()=>{if(!keep.checked)removeDraft();else backup()};
async function prepareDraft(){
 draftId=prefix+base64(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(token))));
 for(const name of Object.keys(sessionStorage)){
  if(!name.startsWith(prefix)||name===draftId)continue;
  try{if(JSON.parse(sessionStorage.getItem(name)).expires<Date.now())sessionStorage.removeItem(name)}catch{}
 }
}
async function restoreDraft(data){
 if(!data.edit||!data.draftKey||!draftId)return;
 try{
  key=await crypto.subtle.importKey("raw",Uint8Array.from(atob(data.draftKey),s=>s.charCodeAt(0)),"AES-GCM",false,["encrypt","decrypt"]);
  const saved=JSON.parse(sessionStorage.getItem(draftId)||"null");
  $("recovery").hidden=false;
  if(!saved)return;
  if(saved.expires!==data.expires)throw Error();
  const bytes=Uint8Array.from(atob(saved.payload),s=>s.charCodeAt(0));
  const raw=await crypto.subtle.decrypt({name:"AES-GCM",iv:Uint8Array.from(saved.iv)},key,bytes);
  const draft=JSON.parse(new TextDecoder().decode(raw));
  keep.checked=true;
  if(draft.text===data.content){removeDraft();return}
  current={...data,content:draft.base,version:draft.version,signature:draft.signature};
  editor.value=draft.text;dirty=true;table();
  draftNote.textContent="미저장 초안 복구됨 · 원래 편집 기준을 유지했습니다.";
  say(draft.version===data.version?"저장하면 동료에게 공유됩니다.":"동료가 문서를 수정했습니다. 저장할 때 최신본과 대조합니다.");
 }catch{
  keep.checked=false;
  draftNote.textContent="복구본을 읽을 수 없습니다. 서버 저장본을 표시합니다.";
 }
}
`;
