// 기존 오버레이와 body 포털에서 같은 초점 순서를 사용한다. 네이티브 dialog는 브라우저에 맡긴다.
const layers=".doc-viewer,.onb-backdrop,.dialog-veil,.decision-veil";
const controls='button,input,select,textarea,a[href],summary,[tabindex],[contenteditable="true"]';
function usable(node:HTMLElement){
  return node.isConnected && !node.closest("[inert]") && !node.matches(":disabled")
    && node.checkVisibility({checkVisibilityCSS:true});
}
function tabs(layer:HTMLElement){
  return Array.from(layer.querySelectorAll<HTMLElement>(controls)).filter(n=>n.tabIndex>=0 && usable(n));
}

export function installModalFocus(){
  let current:HTMLElement|null=null;
  let last:HTMLElement|null=null;
  const origins=new WeakMap<HTMLElement,HTMLElement|null>();
  const blocked=new Set<HTMLElement>();
  const focus=(event:FocusEvent)=>{
    const el=event.target;
    if(!(el instanceof HTMLElement))return;
    const layer=el.closest<HTMLElement>(layers);
    if(layer && !origins.has(layer))origins.set(layer,last);
    last=el;
  };
  function unblock(){
    blocked.forEach(n=>{n.inert=false});blocked.clear();
  }
  function sync(){
    const open=Array.from(document.querySelectorAll<HTMLElement>(layers));
    const top=open.sort((a,b)=>Number(getComputedStyle(a).zIndex)-Number(getComputedStyle(b).zIndex)).at(-1)??null;
    if(top===current)return;
    let resume=current&&!current.isConnected?origins.get(current):null;
    while(resume&&!resume.isConnected){
      const old=resume.closest<HTMLElement>(layers);
      resume=old?origins.get(old):null;
    }
    unblock();
    current=top;
    if(!top){
      if(resume&&usable(resume))resume.focus({preventScroll:true});
      return;
    }
    if(!origins.has(top))origins.set(top,resume??last);
    for(let el:HTMLElement=top;el.parentElement&&el!==document.body;el=el.parentElement){
      for(const other of Array.from(el.parentElement.children)){
        if(other===el||!(other instanceof HTMLElement)||other.inert||other.matches("dialog"))continue;
        other.inert=true;blocked.add(other);
      }
    }
    const card=top.firstElementChild instanceof HTMLElement ? top.firstElementChild:top;
    if(!card.hasAttribute("role"))card.setAttribute("role","dialog");
    card.setAttribute("aria-modal","true");
    if(!card.hasAttribute("aria-label")&&!card.hasAttribute("aria-labelledby")){
      const heading=card.querySelector(".dialog-title,.head-name,.approval-head b,.onb-title,h2,h3");
      card.setAttribute("aria-label",heading?.textContent?.trim()||"작업 창");
    }
    if(!card.hasAttribute("tabindex"))card.tabIndex=-1;
    if(resume&&top.contains(resume)&&usable(resume))resume.focus({preventScroll:true});
    else if(!top.contains(document.activeElement))card.focus({preventScroll:true});
  }
  function key(e:KeyboardEvent){
    if(!current||document.querySelector("dialog:modal"))return;
    if(e.key==="Escape"){
      e.stopPropagation();
      if(e.defaultPrevented||e.isComposing||e.repeat)return;
      e.preventDefault();
      const close=current.querySelector<HTMLButtonElement>("[data-modal-close]");
      if(close)close.click();
      else current.click();
    }
    if(e.key==="Tab"&&!e.defaultPrevented){
      const list=tabs(current),first=list[0],end=list.at(-1);
      if(!first||!end){e.preventDefault();return}
      const active=document.activeElement;
      if(!current.contains(active)||active===current.firstElementChild||
        active===(e.shiftKey?first:end)){
        e.preventDefault();(e.shiftKey?end:first).focus();
      }
    }
  }
  const observer=new MutationObserver(changes=>{
    if(current?.isConnected && last && !last.isConnected && document.activeElement===document.body){
      (current.firstElementChild as HTMLElement|null)?.focus({preventScroll:true});
    }
    if(current&&!current.isConnected||changes.some(change=>Array.from(change.addedNodes).some(n=>
      n instanceof HTMLElement && (n.matches(layers)||n.querySelector(layers)))))sync();
  });
  observer.observe(document.body,{childList:true,subtree:true});
  document.addEventListener("focusin",focus,true);
  document.addEventListener("keydown",key);
  sync();
  return ()=>{observer.disconnect();unblock();document.removeEventListener("focusin",focus,true);document.removeEventListener("keydown",key)};
}
