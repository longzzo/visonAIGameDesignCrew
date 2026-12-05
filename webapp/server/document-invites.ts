import { createServer } from "node:http";
import { randomUUID, randomBytes, createHash, createHmac } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { readKitEdit, saveKitEdit } from "./kit-edit.ts";
import { documentPage } from "./document-page.ts";

type Edit = { base:string; content:string; conflictVersion?:string; choices?:Record<string,"mine"|"saved"> };
type Snapshot = {content:string|null; version:string|null};
type Access = (project:string, edit?:Edit) => {ok:true;data:Snapshot} | {ok:false;currentVersion:string|null;conflicts:unknown[];error:string};
type Invite = {project:string;file:string;id:string;name:string;edit:boolean;expires:number;lastSaved:number;identity:string};
const digest = (s:string) => createHash("sha256").update(s).digest("hex");

export function documentInvites(directory:(project:string)=>string, gdd:Access) {
  const grants = new Map<string,Invite>();
  const secret = randomBytes(32);
  const sign = (id:string, content:string) => createHmac("sha256",secret).update(id).update(content).digest("hex");
  let listening:Promise<URL>|undefined;
  function identity(project:string) {
    const dir=directory(project);
    const stat=lstatSync(dir);
    if (!stat.isDirectory() || !lstatSync(join(dir,"project.json")).isFile()) throw Error();
    return [stat.dev,stat.ino,stat.birthtimeMs].join("/");
  }
  function access(item:Invite, edit?:Edit) {
    const {project,file}=item;
    if(identity(project)!==item.identity) throw Error();
    const dir=directory(project);
    if(file==="GDD.md"){
      const stat=lstatSync(join(dir,file));
      const history=lstatSync(join(dir,"history"),{throwIfNoEntry:false});
      if(!stat.isFile() || stat.nlink!==1 || stat.size>2000000 || (history && !history.isDirectory())) throw Error();
      return gdd(project,edit);
    }
    const data=readKitEdit(dir,file);
    if(data.content===null || lstatSync(join(dir,"kit",file)).nlink!==1) throw Error();
    return edit ? saveKitEdit(dir,file,{...edit,baseVersion:digest(edit.base)}) : {ok:true as const,data};
  }

  const server=createServer(async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Content-Type-Options","nosniff");
    const reply=(status:number,data:object={error:"초대 주소와 접근 권한을 확인하세요."})=>{
      res.writeHead(status,{"Content-Type":"application/json; charset=utf-8"});
      res.end(JSON.stringify(data));
    };
    try {
      const origin=await listening;
      if(!origin || req.headers.host!==origin.host) return reply(403);
      if(req.method==="GET" && req.url==="/"){
        const nonce=randomBytes(16).toString("hex");
        res.setHeader("Content-Security-Policy", "default-src 'none'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'");
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
        res.end(documentPage.replace(/__NONCE__/g,nonce));
        return;
      }
      if(req.method!=="POST" || req.headers.origin!==origin.origin || !["/read","/save"].includes(req.url||"")) return reply(403);
      const key=digest(req.headers.authorization||"");
      const item=grants.get(key);
      const saving=req.url==="/save";
      if(!item || Date.now()>=item.expires || (saving && !item.edit)) return reply(403);
      let bytes=0;
      const chunks:Buffer[]=[];
      for await(const chunk of req){
        bytes+=chunk.length;
        if(bytes>(saving?6000000:2)) return reply(413);
        chunks.push(chunk);
      }
      const input=JSON.parse(Buffer.concat(chunks).toString()||"{}");
      if(Object.keys(input).some(k=>!["base","content","signature","conflictVersion","choices"].includes(k))) return reply(400);
      if(saving && (typeof input.base!=="string" || typeof input.content!=="string" ||
        Buffer.byteLength(input.content)>2000000 || sign(item.id,input.base)!==input.signature)) return reply(400);
      if(grants.get(key)!==item || Date.now()>=item.expires) return reply(403);
      const result=access(item,saving?input:undefined);
      if(!result.ok) return reply(409,result);
      if(saving) item.lastSaved=Date.now();
      const {identity:_,...info}=item;
      const draftKey=item.edit ? createHmac("sha256",secret).update("draft:"+item.id).digest("base64") : undefined;
      reply(200,{...info,...result.data,draftKey,signature:sign(item.id,result.data.content!)});
    } catch { reply(422,{error:"파일 형식, 잠금 또는 프로젝트 상태를 확인하세요."}); }
  });
  server.requestTimeout=30000;
  server.maxConnections=32;
  async function listen(){
    const port=Number(process.env.VE_DOCUMENT_PORT||0);
    const configured=process.env.VE_DOCUMENT_ORIGIN;
    if(configured && (!port || !configured.startsWith("https://") || new URL(configured).origin!==configured)) throw Error();
    await new Promise<void>((resolve,reject)=>{
      server.once("error",reject);
      server.listen(port,"127.0.0.1",()=>{server.off("error",reject);resolve()});
    });
    server.unref();
    return new URL(configured||"http://127.0.0.1:"+(server.address() as {port:number}).port);
  }
  return {
    close(){grants.clear();server.close()},
    async manage(project:string,file:string,input:{action:string;name?:string;edit?:boolean;id?:string}){
      let url:string|undefined;
      for(const [key,item] of grants)
        if(item.expires<=Date.now() || (input.action==="revoke" && item.project===project && item.file===file && item.id===input.id)) grants.delete(key);
      if(input.action==="create"){
        const name=input.name?.trim();
        if(!name || name.length>40 || typeof file!=="string") throw Error();
        const origin=await (listening??=listen().catch(e=>{listening=undefined;throw e}));
        if(grants.size>=100) throw Error();
        const item={id:randomUUID(),project,file,name,edit:input.edit===true,expires:Date.now()+3600000,lastSaved:0,identity:identity(project)};
        access(item);
        const token=randomBytes(32).toString("hex");
        grants.set(digest("Bearer "+token),item);
        url=origin.origin+"/#"+token;
      } else if(!["list","revoke"].includes(input.action)) throw Error();
      return {url,items:[...grants.values()].filter(i=>i.project===project && i.file===file).map(({identity:_,...info})=>info)};
    }
  };
}
