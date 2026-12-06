const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const base = "https://generativelanguage.googleapis.com/v1beta/";
const valid = /^models\/gemini-[a-zA-Z0-9.-]{1,100}$/;
class Notice extends Error {}
const refuse = message => {throw new Notice(message)};

// Protect the payload without depending on Chromium's delayed Local State write.
function windowsKeyStorage(legacy){
  const prefix=Buffer.from("VE-DPAPI-1\0");
  const root=process.env.SystemRoot;
  const exe=root&&path.isAbsolute(root)?path.join(root,"System32","WindowsPowerShell","v1.0","powershell.exe"):null;
  const protect=(data,operation)=>new Promise((resolve,reject)=>{
    const fail=()=>reject(new Notice("Windows 계정 보호 저장소를 열지 못했습니다. 같은 계정으로 로그인했는지 확인하세요."));
    if(!exe||process.platform!=="win32"||data.length>16384)return fail();
    const command="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"+
      "$m=[IO.MemoryStream]::new();[Console]::OpenStandardInput().CopyTo($m);"+
      "$b=[Security.Cryptography.ProtectedData]::"+operation+"($m.ToArray(),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);"+
      "[Console]::OpenStandardOutput().Write($b,0,$b.Length)";
    // The process arguments and environment never carry the personal key.
    const child=require("node:child_process").execFile(exe,["-NoLogo","-NoProfile","-NonInteractive","-Command",command],
      {windowsHide:true,encoding:"buffer",timeout:10000,maxBuffer:16384,cwd:path.dirname(exe),
        env:{SystemRoot:root,WINDIR:root,PATH:path.dirname(exe),PSModulePath:path.join(path.dirname(exe),"Modules"),
          USERPROFILE:process.env.USERPROFILE,APPDATA:process.env.APPDATA,LOCALAPPDATA:process.env.LOCALAPPDATA,
          TEMP:process.env.TEMP,TMP:process.env.TMP}},
      (err,out)=>err||!out.length?fail():resolve(out));
    child.stdin.on("error",fail);
    child.stdin.end(data);
  });
  return {
    isEncryptionAvailable:()=>process.platform==="win32"&&!!exe,
    async encryptString(key){
      const raw=Buffer.from(key);
      const encrypted=await protect(raw,"Protect");
      if(encrypted.includes(raw)||!(await protect(encrypted,"Unprotect")).equals(raw))
        refuse("암호화 결과를 확인할 수 없어 기존 키를 유지했습니다.");
      return Buffer.concat([prefix,encrypted]);
    },
    async decryptString(data){
      if(!data.subarray(0,prefix.length).equals(prefix)){
        try{return legacy.decryptString(data)}
        catch{refuse("이전 버전의 키를 열지 못했습니다. 같은 Windows 계정에서 키를 다시 등록하세요.")}
      }
      return (await protect(data.subarray(prefix.length),"Unprotect")).toString("utf8");
    }
  };
}

function partsOf(input) {
  const {prompt,files}=input;
  if(typeof prompt!=="string"||!prompt.trim()||prompt.length>16000||!Array.isArray(files)||files.length>4)
    refuse("검토 요청은 16,000자, 첨부는 4개까지입니다.");
  let bytes=0;
  const parts=[{text:prompt}];
  for(const [index,{mime,data}] of files.entries()){
    if(typeof data!=="string"||data.length>14*1024*1024)refuse("첨부 합계는 10MiB까지입니다.");
    const raw=Buffer.from(data,"base64");
    const signature={"image/png":"89504e470d0a1a0a","image/jpeg":"ffd8ff","application/pdf":"255044462d"}[mime];
    bytes+=raw.length;
    if(bytes>10*1024*1024||typeof signature!=="string"||!raw.subarray(0,8).toString("hex").startsWith(signature)||raw.toString("base64")!==data)
      refuse("PNG, JPEG, PDF 원본을 합계 10MiB 이내로 선택하세요.");
    parts.push({text:"첨부 "+(index+1)}, {inlineData:{mimeType:mime,data}});
  }
  return parts;
}

function keyFilePresent(file,provider){
  try{
    if(fs.statSync(file).isFile())return true;
  }catch(error){
    if(error.code==="ENOENT")return false;
  }
  refuse(provider+" 키 저장 위치를 확인하세요.");
}

function createGemini({directory,storage,confirm,send=fetch}){
  let busy=false, catalog=new Set(), catalogKey="";
  return async function handle(body){
    if(busy)return {error:"다른 Gemini 요청이 진행 중입니다."};
    busy=true;
    try{
      const file=path.join(directory(),"gemini-key.bin");
      const saved=keyFilePresent(file,"Gemini");
      if(body.action==="status")return {saved};
      if(body.action==="remove"){
        if(saved)fs.unlinkSync(file);
        catalog.clear();catalogKey="";return {saved:false};
      }
      if(process.platform!=="win32"||!storage.isEncryptionAvailable())refuse("Windows 계정 보호 저장소를 사용할 수 없습니다.");
      if(body.action==="save"){
        if(typeof body.key!=="string"||!/^[!-~]{16,512}$/.test(body.key))refuse("키에 공백이 없는지 확인하세요.");
        const tmp=file+"."+crypto.randomUUID()+".tmp";
        try {
          fs.writeFileSync(tmp,await storage.encryptString(body.key),{flag:"wx",mode:0o600,flush:true});
          fs.renameSync(tmp,file);
        }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
        catalog.clear();catalogKey="";return {saved:true};
      }
      if(!saved)refuse("먼저 이 PC에 Gemini API 키를 등록하세요.");
      const encrypted=fs.readFileSync(file);
      const fingerprint=crypto.createHash("sha256").update(encrypted).digest("hex");
      const key=await storage.decryptString(encrypted);
      const query=async (suffix,payload)=>{
        const r=await send(base+suffix,{headers:{"x-goog-api-key":key,...(payload?{"Content-Type":"application/json"}:{})},
          method:payload?"POST":"GET",body:payload?JSON.stringify(payload):undefined,redirect:"error",signal:AbortSignal.timeout(90000)});
        if(!r.ok)refuse(r.status===429?"Google 사용 한도에 도달했습니다. 다른 모델은 호출하지 않았습니다.":
          "Google API 오류 ("+r.status+"). 키·모델 권한과 첨부 지원 범위를 확인하세요.");
        return r.json();
      };
      if(body.action==="models"){
        catalog.clear();
        const data=await query("models?pageSize=1000");
        catalog=new Set(data.models?.filter(m=>valid.test(m.name)&&!m.name.includes(key)&&m.supportedGenerationMethods?.includes("generateContent")).map(m=>m.name));
        catalogKey=fingerprint;
        return {models:[...catalog].sort(),more:!!data.nextPageToken};
      }
      if(body.action!=="review"||body.consent!==true||catalogKey!==fingerprint||!catalog.has(body.model))refuse("모델 목록을 확인하고 이번 요청의 외부 전송에 동의하세요.");
      const parts=partsOf(body);
      if(body.prompt.includes(key))refuse("요청에서 API 키를 지워 주세요.");
      if(!await confirm(body.model,body.prompt,body.files.length))return {cancelled:true};
      if(!fs.readFileSync(file).equals(encrypted))refuse("키가 바뀌었습니다. 모델 목록을 다시 확인하세요.");
      const data=await query(body.model+":generateContent",{contents:[{role:"user",parts}],generationConfig:{maxOutputTokens:4096}});
      const c=data.candidates?.[0];
      const text=c?.content?.parts?.filter(p=>!p.thought&&typeof p.text==="string").map(p=>p.text).join("\n");
      if(!text)refuse("표시할 텍스트가 없습니다. 첨부 지원과 응답 차단 여부를 확인하세요.");
      const redact=s=>String(s).replaceAll(key,"[키 숨김]");
      const tokens=data.usageMetadata?.totalTokenCount;
      return {text:redact(text),version:redact(data.modelVersion||"미보고"),complete:c.finishReason==="STOP",
        tokens:Number.isSafeInteger(tokens)?tokens:null};
    }catch(error){
      return {error:error instanceof Notice?error.message:"보호 저장소 또는 Google 연결을 확인하세요. 전송 후 응답이 끊기면 사용량이 발생할 수 있습니다."};
    }finally{busy=false}
  };
}
function createNvidiaVault({directory,storage}){
  let saving=false;
  const file=()=>path.join(directory(),"nvidia-personal.bin");
  const ready=()=>process.platform==="win32"&&storage.isEncryptionAvailable();
  return {
    async read(){
      if(!ready())throw new Error("보호 저장소 사용 불가");
      const data=fs.readFileSync(file());
      const key=await storage.decryptString(data);
      if(!fs.readFileSync(file()).equals(data))throw new Error("키가 변경됐습니다.");
      return key;
    },
    async manage(body){
      try{
        const name=file();
        if(saving&&body.action!=="status")return {error:"개인 키가 저장되는 중입니다."};
        if(body.action==="remove"){
          if(keyFilePresent(name,"NVIDIA"))fs.unlinkSync(name);
        }else if(body.action==="save"){
          if(!ready())return {error:"Windows 보호 저장소를 사용할 수 없습니다."};
          if(typeof body.key!=="string"||!/^[!-~]{16,512}$/.test(body.key))return {error:"공백 없이 키를 입력하세요."};
          const tmp=name+"."+crypto.randomUUID()+".tmp";
          saving=true;
          try{
            fs.writeFileSync(tmp,await storage.encryptString(body.key),{mode:0o600,flag:"wx",flush:true});
            fs.renameSync(tmp,name);
          }finally{saving=false;if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
        }else if(body.action!=="status")return {error:"지원하지 않는 작업입니다."};
        return {saved:keyFilePresent(name,"NVIDIA")};
      }catch{return {error:"개인 키 저장소에 접근할 수 없습니다."}}
    }
  };
}
module.exports={createGemini,createNvidiaVault,windowsKeyStorage};
