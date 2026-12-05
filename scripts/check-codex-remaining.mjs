// 계정 식별자나 인증 응답을 저장하지 않고 한도 숫자만 출력한다.
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";

const runner = spawn(process.argv[2], ["app-server"], {windowsHide:true, stdio:["pipe","pipe","ignore"]});
const send = message => runner.stdin.write(JSON.stringify(message)+"\n");
const timer = setTimeout(()=>runner.kill(),20000);
process.exitCode = 1;
try {
  const lines = createInterface({input:runner.stdout});
  send({id:0, method:"initialize", params:{clientInfo:{name:"vision_engine_qa", version:"1.0"}}});
  for await (const line of lines) {
    let response;
    try { response=JSON.parse(line); } catch { continue; }
    if(response.error) break;
    if(response.id===0 && response.result) {
      send({method:"initialized"});
      send({id:1,method:"account/rateLimits/read"});
    }
    if(response.id!==1 || !response.result) continue;
    const rate=response.result.rateLimitsByLimitId?.codex ?? response.result.rateLimits;
    if(rate?.limitId!=="codex") break;
    const windows=[rate.primary,rate.secondary].filter(Boolean);
    if(!windows.length || windows.some(w=>!Number.isFinite(w.usedPercent) || w.usedPercent<0 ||
       w.usedPercent>100 || !(w.windowDurationMins>0) || !(w.resetsAt>Date.now()/1000))) break;
    console.log(JSON.stringify({at:Date.now(), windows:windows.map(w=>({
      minutes:w.windowDurationMins, remaining:100-w.usedPercent, resets:w.resetsAt
    }))}));
    process.exitCode=0;
    break;
  }
} finally { clearTimeout(timer); runner.kill(); }
