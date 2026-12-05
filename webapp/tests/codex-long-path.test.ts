import {test,expect,vi} from "vitest";
import {mkdtempSync,mkdirSync,copyFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {findCodexExecutable} from "../server/subscription-agents.mjs";

test.skipIf(process.platform!=="win32")("dispatches a native executable from a long Korean path without a shell",()=>{
  const root=mkdtempSync(path.join(tmpdir(),"ve-cli-"));
  try{
    const dir=path.join(root,...Array(10).fill("길이가 긴 스튜디오 설치 경로와 공용 작업 폴더"));
    const file=path.join(dir,"codex.exe");
    expect(file.length).toBeGreaterThan(260);
    mkdirSync(path.toNamespacedPath(dir),{recursive:true});
    copyFileSync(path.join(process.env.SystemRoot!,"System32","where.exe"),path.toNamespacedPath(file));
    vi.stubEnv("VE_CODEX_CLI",file);
    const exe=findCodexExecutable();
    expect(exe).toBe(path.toNamespacedPath(file));
    expect(spawnSync(exe,["/?"],{windowsHide:true,shell:false,timeout:5000}).status).toBe(0);
  }finally{vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true})}
});
