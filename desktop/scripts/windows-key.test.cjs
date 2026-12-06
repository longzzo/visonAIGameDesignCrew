const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {randomUUID}=require("node:crypto");
const {windowsKeyStorage,createNvidiaVault}=require("../gemini.cjs");

test("Windows protection survives a fresh instance and rejects tampering",{skip:process.platform!=="win32"},async()=>{
  const secret=randomUUID();
  const blob=await windowsKeyStorage(null).encryptString(secret);
  const fresh=windowsKeyStorage(null);
  assert(!blob.includes(secret));
  assert((await fresh.decryptString(blob))===secret);
  blob[blob.length-1]^=1;
  await assert.rejects(fresh.decryptString(blob));
  await assert.rejects(fresh.decryptString(Buffer.from("legacy")),/다시 등록/);
});

test("a failed replacement preserves the key; deletion cancels an in-progress read",{skip:process.platform!=="win32"},async t=>{
  const dir=fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(),"ve-vault-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const secret=randomUUID();
  let finish;
  const storage={isEncryptionAvailable:()=>true,encryptString:async key=>{
    if(key!==secret)throw Error("unavailable");
    return Buffer.from("mock");
  },decryptString:()=>new Promise(resolve=>finish=()=>resolve(secret))};
  const v=createNvidiaVault({directory:()=>dir,storage});
  assert((await v.manage({action:"save",key:secret})).saved);
  assert((await v.manage({action:"save",key:randomUUID()})).error);
  assert.deepEqual(await v.manage({action:"status"}),{saved:true});
  const read=v.read();
  assert.equal((await v.manage({action:"remove"})).saved,false);
  finish();
  await assert.rejects(read);
});

test("개인 NVIDIA 키 경로 오류를 등록 여부와 구분한다",async t=>{
  const path=require("node:path");
  const dir=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"ve-nvidia-status-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const entry=path.join(dir,"nvidia-personal.bin");
  const vault=createNvidiaVault({directory:()=>dir});
  fs.mkdirSync(entry);
  assert((await vault.manage({action:"status"})).error);
  assert((await vault.manage({action:"remove"})).error);
  assert(fs.statSync(entry).isDirectory());
  fs.rmdirSync(entry);
  assert.deepEqual(await vault.manage({action:"status"}),{saved:false});
  fs.writeFileSync(entry,"fixture");
  assert.deepEqual(await vault.manage({action:"status"}),{saved:true});
});
