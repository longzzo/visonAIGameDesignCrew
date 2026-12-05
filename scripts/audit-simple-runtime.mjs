// node scripts/audit-simple-runtime.mjs <Windows 빌드 폴더>
// 설치본 런타임의 Node 호출을 관찰한다. OS 전체나 다른 프로그램의 사용량은 측정하지 않는다.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import cp from "node:child_process";
import {syncBuiltinESMExports} from "node:module";
import {fileURLToPath, pathToFileURL} from "node:url";
import {createHash} from "node:crypto";
import {once} from "node:events";
import {setTimeout as sleep} from "node:timers/promises";

const build = path.resolve(process.argv[2]);
const repo = path.join(build,"win-unpacked/resources/vision-engine");
const runtime = path.join(repo,"webapp/dist-server/runtime.mjs");
const model = "test-public/model";
const nv = "https://integrate.api.nvidia.com/v1";
const read = file => JSON.parse(fs.readFileSync(file,"utf8"));
const write = (file,data) => fs.writeFileSync(file,JSON.stringify(data,null,2));

if (process.argv[3] === "--worker") {
  const root = process.env.VE_DATA_ROOT;
  const mode = () => read(path.join(root,"mode.json"));
  const log = event => fs.appendFileSync(path.join(root,"events.jsonl"),JSON.stringify([mode(),event])+"\n");
  function deny(kind) { log("blocked:"+kind); throw Error("External call blocked"); }
  for (const fn of ["spawn","exec","execFile","fork","spawnSync","execSync","execFileSync"])
    cp[fn] = () => deny("process");
  cp.ChildProcess.prototype.spawn = () => deny("process");
  syncBuiltinESMExports();
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function(...args) {
    const opts = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (opts?.host !== "127.0.0.1" || Number(opts.port)!==11434 || opts.path) deny("socket");
    log("tcp:ollama");
    return connect.apply(this,args);
  };
  const real = globalThis.fetch;
  globalThis.fetch = async (input, opts) => {
    const address = String(input?.url ?? input);
    if (/^http:\/\/127\.0\.0\.1:11434\/api\/(tags|show|chat)$/.test(address)) {
      log("ollama:"+address.split("/").at(-1));
      if (mode()!=="local") throw Error("Ollama offline (fixture)");
      return real(input,{...opts, redirect:"error"});
    }
    if (address===nv+"/chat/completions" && ["evaluation","limited"].includes(mode())) {
      assert.equal(JSON.parse(opts.body).model,model);
      log("mock:nvidia");
      return mode()==="limited" ? Response.json({}, {status:429})
        : Response.json({model,choices:[{message:{content:"시안 검토"},finish_reason:"stop"}]});
    }
    deny("fetch");
  };
  assert.throws(()=>cp.spawn("audit-probe"),/blocked/);
  assert.throws(()=>new net.Socket().connect({host:"example.invalid",port:443}),/blocked/);
  await assert.rejects(fetch("https://example.invalid"),/blocked/);
  write(path.join(root,"mode.json"),"startup");
  await import(pathToFileURL(runtime).href);
} else {
  const root = fs.mkdtempSync(path.join(build,"call-audit-"));
  process.env.VE_DATA_ROOT = root;
  const {setSubscriptionSettings} = await import("../webapp/server/subscription-policy.mjs");
  const config = path.join(root,"openclaw.json");
  write(config,{models:{providers:{nvidia:{baseUrl:nv,apiKey:"fixture",models:[{id:model}]}}}});
  write(path.join(root,"mode.json"),"selftest");
  write(path.join(root,"mcp.json"),{servers:[],assignments:{}});
  const probe=net.createServer().listen(0,"127.0.0.1");
  await once(probe,"listening");
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const url="http://127.0.0.1:"+port;
  const worker=cp.spawn(process.execPath,[fileURLToPath(import.meta.url),build,"--worker"],{
    windowsHide:true,stdio:["ignore","ignore","inherit"],env:{...process.env,
      VE_RUNTIME_PORT:String(port),VE_REPO_ROOT:repo,VE_VAULT_DIR:root,
      VE_MCP_CONFIG:path.join(root,"mcp.json"),OPENCLAW_CONFIG_PATH:config,VE_OPENCLAW_HOME:root}
  });
  const stopped=once(worker,"exit");
  const rows=[];
  try {
    for(let attempt=0;;attempt++){
      assert(worker.exitCode===null && attempt<100,"Runtime unavailable");
      if(await fetch(url+"/index.html").then(r=>r.ok).catch(()=>false)) break;
      await sleep(150);
    }
    const receipts=path.join(root,"workspace/simple-model-requests");
    const seen=new Set();
    for(const mode of ["local","offline","unconfirmed","sensitive","evaluation","limited"]){
      setSubscriptionSettings({simpleLocalEnabled:true,simpleSubscriptionDefault:false,
        apiFallbackEnabled:mode!=="offline",apiFallbackModel:"nvidia/"+model});
      write(path.join(root,"mode.json"),mode);
      const task="회의록을 한 줄로 요약해줘: 시안 검토"+(mode==="sensitive"?" Bearer test-fixture":"");
      const result=await fetch(url+"/api/dev-meeting",{method:"POST",signal:AbortSignal.timeout(90000),
        headers:{"Content-Type":"application/json"},body:JSON.stringify({leadId:"art",task,publicEvaluation:mode!=="unconfirmed"})});
      assert(result.ok);
      const events=(await result.text()).split(/\r?\n/).filter(line=>line.startsWith("data:")).map(line=>JSON.parse(line.slice(5)));
      const files=fs.readdirSync(receipts).filter(f=>!seen.has(f));
      assert.equal(files.length,1,mode); seen.add(files[0]);
      const receipt=read(path.join(receipts,files[0]));
      const completed=["local","evaluation"].includes(mode);
      assert.equal(receipt.subscriptionCalls,0);
      assert.equal(receipt.subscriptionAllowed,false);
      assert.equal(receipt.calls,completed||mode==="limited"?1:0,mode);
      assert.equal(receipt.failedCalls,mode==="limited"?1:0,mode);
      assert.equal(events.some(e=>e.kind==="done"&&e.ok),completed,mode);
      rows.push({mode,receipt});
    }
  } finally { worker.kill(); await stopped; }
  const observed=fs.readFileSync(path.join(root,"events.jsonl"),"utf8").trim().split("\n").map(JSON.parse);
  const calls=mode=>observed.filter(e=>e[0]===mode).map(e=>e[1]);
  assert.deepEqual(calls("selftest"),["blocked:process","blocked:socket","blocked:fetch"]);
  assert.deepEqual(calls("startup"),[]);
  const runs=read(path.join(root,"workspace/subscription-runs.json"));
  assert.equal(runs.length,3);
  assert.equal(new Set(rows.map(row=>row.receipt.requestId)).size,rows.length);
  const reasons={offline:"nvidia_unconfigured",unconfirmed:"nvidia_confirmation",sensitive:"nvidia_sensitive"};
  for(const row of rows){
    const matches=runs.filter(run=>run.requestId===row.receipt.requestId);
    assert.equal(matches.length,row.receipt.calls);
    if(reasons[row.mode]){
      assert.equal(row.receipt.stopReason,"model-unavailable-before-call");
      assert(row.receipt.routeBlocks.includes(reasons[row.mode]));
    } else {
      const {provider,status,actualModel,callNumber}=matches[0];
      assert.equal(provider,row.mode==="local"?"ollama":"nvidia");
      assert.equal(status,row.mode==="limited"?"failed":"completed");
      assert.equal(callNumber,1);
      row.run={provider,status,actualModel,callNumber};
    }
    row.observed=calls(row.mode);
    assert(!row.observed.some(event=>event.startsWith("blocked:")),row.mode);
    if(row.mode==="local") assert(row.observed.includes("tcp:ollama"));
    assert.equal(row.observed.filter(e=>e==="ollama:chat").length,row.mode==="local"?1:0);
    assert.equal(row.observed.filter(e=>e==="mock:nvidia").length,["evaluation","limited"].includes(row.mode)?1:0);
  }
  write(path.join(build,"call-audit.json"),{scope:"isolated Node, packaged runtime, real Ollama, simulated offline and NVIDIA",
    runtime:createHash("sha256").update(fs.readFileSync(runtime)).digest("hex"),selftest:calls("selftest"),startup:calls("startup"),rows});
  console.log("검증 통과",rows.length);
}
