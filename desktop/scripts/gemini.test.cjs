const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {createGemini} = require("../gemini.cjs");

test("manual review boundaries with simulated provider and storage",{skip:process.platform!=="win32"},async t=>{
  const dir=fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(),"ve-review-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const key=require("node:crypto").randomUUID();
  const model="models/gemini-fixture";
  let approved=false,limited=false;
  const calls=[];
  const run=createGemini({directory:()=>dir,confirm:async()=>approved,
    storage:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()},
    send:async(url,init)=>{
      calls.push({url,init});
      if(limited)return {ok:false,status:429};
      return {ok:true,json:async()=>init.method==="GET"?
        {models:[model,"models/gemini-../x"].map(name=>({name,supportedGenerationMethods:["generateContent"]}))}:
        {candidates:[{finishReason:"STOP",content:{parts:[{text:"secret",thought:true},{text:key}]}}]}};
    }});
  const files=["89504e470d0a1a0a00","89504e470d0a1a0a01"].map(hex=>({
    mime:"image/png",data:Buffer.from(hex,"hex").toString("base64"),name:"private-filename"
  }));
  const body={action:"review",model,prompt:"비교",files,consent:true};
  assert.deepEqual(await run({action:"save",key}),{saved:true});
  assert.deepEqual(await run({action:"status"}),{saved:true});
  assert.ok((await run(body)).error);
  assert.equal(calls.length,0);
  assert.deepEqual((await run({action:"models"})).models,[model]);
  assert.ok((await run(body)).cancelled);
  approved=true;
  for(const patch of [{consent:false},{model:model+"2"},{prompt:key},{files:[{mime:"application/pdf",data:files[0].data}]}])
    assert.ok((await run({...body,...patch})).error);
  assert.equal(calls.length,1);
  assert.equal((await run(body)).text,"[키 숨김]");
  const {url,init}=calls[1];
  assert.equal(url,"https://generativelanguage.googleapis.com/v1beta/"+model+":generateContent");
  assert.equal(init.redirect,"error");
  assert.equal(init.headers["x-goog-api-key"],key);
  assert.ok(!init.body.includes("private-filename")&&!init.body.includes(key));
  assert.deepEqual(JSON.parse(init.body).contents[0].parts.filter(p=>p.inlineData).map(p=>p.inlineData.data),files.map(f=>f.data));
  limited=true;
  assert.match((await run(body)).error,/한도/);
  await run({action:"save",key:key+"x"});
  assert.ok((await run(body)).error);
  assert.deepEqual(await run({action:"remove"}),{saved:false});
  assert.ok((await run(body)).error);
  assert.equal(calls.length,3);
});

test("키 저장 경로 오류와 미등록을 구분하고 복구 후 다시 조회한다",async t=>{
  const path=require("node:path");
  const dir=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"ve-gemini-status-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const entry=path.join(dir,"gemini-key.bin");
  const run=createGemini({directory:()=>dir});
  fs.mkdirSync(entry);
  assert.deepEqual(await run({action:"status"}),{error:"Gemini 키 저장 위치를 확인하세요."});
  fs.rmdirSync(entry);
  assert.deepEqual(await run({action:"status"}),{saved:false});
  fs.writeFileSync(entry,"test marker");
  assert.deepEqual(await run({action:"status"}),{saved:true});
});
