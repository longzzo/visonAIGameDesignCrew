import {it,expect,vi} from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {manageScene,acquireWorkspaceLease} from "../server/workspace-lease.mjs";

it("씬별 배정, 인계 충돌, 메타 변경, 삭제, 만료와 실행 잠금을 확인한다",()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"ve-scene-"));
  vi.spyOn(os,"homedir").mockReturnValue(root);
  try {
    fs.mkdirSync(path.join(root,"Assets"));
    fs.mkdirSync(path.join(root,"ProjectSettings"));
    for(const f of ["ProjectSettings/ProjectVersion.txt","Assets/A.unity","Assets/B.unity"])
      fs.writeFileSync(path.join(root,f),"scene");
    type View={stamp:string|null;scene:string;active:boolean;row?:{revision:string;person:string;until:number;history:unknown[]}};
    const read=(scene="Assets/A.unity")=>manageScene({action:"read",scene,workdir:root}) as View;
    const act=(v:View,action:string,person="가",reviewed=false)=>manageScene({
      action,person,reviewed,hours:1,revision:v.row?.revision??null,stamp:v.stamp,scene:v.scene,workdir:root
    }) as View;
    expect(()=>read("../Assets/A.unity")).toThrow();
    const first=read(),lease=acquireWorkspaceLease(root,{});
    try {expect(()=>act(first,"claim")).toThrow(/잠금/)} finally{lease.release()}
    act(first,"claim");
    expect(()=>act(first,"claim")).toThrow(/바뀌/);
    const b=act(read("Assets/B.unity"),"claim","나");
    expect(()=>acquireWorkspaceLease(path.join(root,"Assets"),{})).toThrow(/담당/);
    const before=read();
    fs.writeFileSync(path.join(root,"Assets/A.unity.meta"),"guid");
    expect(()=>act(before,"transfer","다",true)).toThrow(/바뀌/);
    expect(()=>act(read(),"transfer","다")).toThrow(/변경/);
    act(read(),"transfer","다",true);
    expect(read().row?.person).toBe("다");
    act(read(),"renew");
    fs.unlinkSync(path.join(root,"Assets/A.unity"));
    expect(act(read(),"release","",true).row?.history).toHaveLength(4);
    expect(()=>acquireWorkspaceLease(root,{})).toThrow(/담당/);
    vi.spyOn(Date,"now").mockReturnValue(b.row!.until);
    expect(read(b.scene).active).toBe(false);
    expect(()=>act(b,"renew")).toThrow(/만료/);
    acquireWorkspaceLease(root,{}).release();
  } finally {vi.restoreAllMocks();fs.rmSync(root,{recursive:true,force:true});}
});
