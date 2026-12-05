import {test,expect,vi} from "vitest";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {documentInvites} from "../server/document-invites";

test("file invite rejects stale choices, other files, forged bases, revoked and expired access",async()=>{
 const root=mkdtempSync(join(tmpdir(),"invite-"));
 const doc=documentInvites(()=>root,()=>{throw Error()});
 mkdirSync(join(root,"kit"));
 const file=join(root,"kit","balance.json");
 writeFileSync(join(root,"project.json"),"{}");
 writeFileSync(file,'{"hp":5,"coins":1}');
 const manage=(action:string,edit=false,id?:string)=>doc.manage("game","balance.json",{action,edit,id,name:"팀원"});
 vi.stubEnv("VE_DOCUMENT_ORIGIN","");vi.stubEnv("VE_DOCUMENT_PORT","0");
 try{
  const a=new URL((await manage("create",true)).url!);
  const b=new URL((await manage("create")).url!);
  const post=(url:URL,body?:object,origin=url.origin)=>fetch(url.origin+(body?"/save":"/read"),{
    method:"POST",headers:{origin,authorization:"Bearer "+url.hash.slice(1)},body:JSON.stringify(body||{})
  });
  const start=await (await post(a)).json();
  expect(Buffer.from(start.draftKey,"base64").length).toBe(32);
  expect((await (await post(b)).json()).draftKey).toBeUndefined();
  expect(JSON.stringify(await manage("list"))).not.toContain(start.draftKey);
  const save={base:start.content,content:'{"hp":8,"coins":1}',signature:start.signature};
  expect((await post(b,save)).status).toBe(403);
  expect((await post(a,save,"https://evil.invalid")).status).toBe(403);
  expect((await post(a,{...save,file:"other.json"})).status).toBe(400);
  expect((await post(a,{...save,base:"{}"})).status).toBe(400);
  await expect(doc.manage("game","../project.json",{action:"create",name:"x"})).rejects.toThrow();
  writeFileSync(file,'{"hp":7,"coins":1}');
  const conflict=await (await post(a,save)).json();
  const choice={...save,conflictVersion:conflict.currentVersion,choices:{[conflict.conflicts[0].key]:"mine"}};
  writeFileSync(file,'{"hp":9,"coins":3}');
  const stale=await post(a,choice);
  expect(stale.status).toBe(409);
  const updated=await stale.json();
  expect((await post(a,{...choice,conflictVersion:updated.currentVersion})).status).toBe(200);
  expect(JSON.parse(readFileSync(file,"utf8"))).toEqual({hp:8,coins:3});
  expect(JSON.stringify(await manage("list"))).not.toContain(a.hash.slice(1));
  await manage("revoke",false,start.id);
  expect((await post(a,save)).status).toBe(403);
  expect((await post(b)).status).toBe(200);
  vi.spyOn(Date,"now").mockReturnValue(Date.now()+3600001);
  expect((await post(b)).status).toBe(403);
 }finally{vi.restoreAllMocks();vi.unstubAllEnvs();doc.close();rmSync(root,{recursive:true,force:true})}
});
