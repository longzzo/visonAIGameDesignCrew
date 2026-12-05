import {assetReviewReport, assetVersionCsv, transferLoadingSummary, unitySizeSummary} from "../src/lib/asset-review-report";
import {parseDataCsv} from "../shared/data-csv";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createCanvas} from "@napi-rs/canvas";
import {beforeEach,afterEach,it,expect,vi} from "vitest";
const mock=vi.hoisted(()=>({acquire:vi.fn()}));
vi.mock("../server/mcp-execution.mjs",()=>({acquireMcpExecution:mock.acquire}));
import {createAsset,addAssetImage,approveAsset,readAsset,rebindRestoredAsset} from "../server/asset-store.mjs";
import {previewAssetTransfer,transferAssetToUnity} from "../server/asset-unity.mjs";
import {assetImportProfile,previewAssetUnitySettings,applyAssetUnitySettings} from "../server/asset-unity-settings.mjs";

let temp:string,unity:string,record:any,imagePath:string,meta:string,execution:any,current:any,change:any;
const input=()=>({workdir:unity,profile:"ui"});
beforeEach(async()=>{
  temp=fs.mkdtempSync(path.join(os.tmpdir(),"ve-import-settings-"));vi.stubEnv("VE_DATA_ROOT",temp);
  const project=path.join(temp,"workspace/projects/test");fs.mkdirSync(project,{recursive:true});fs.writeFileSync(path.join(project,"project.json"),"{}");
  unity=path.join(temp,"unity");fs.mkdirSync(path.join(unity,"Assets"),{recursive:true});fs.mkdirSync(path.join(unity,"ProjectSettings"));fs.writeFileSync(path.join(unity,"ProjectSettings/ProjectVersion.txt"),"m_EditorVersion: 6000.3.10f1\n");
  const canvas=createCanvas(16,16);canvas.getContext("2d").fillRect(0,0,16,16);
  record=createAsset("test",{title:"test",kind:"ui",purpose:"test",brief:"test",width:16,height:16,format:"png",alpha:"opaque",palette:[],commercial:false});
  record=(await addAssetImage("test",record.id,record.revision,{kind:"candidate",name:"test.png",base64:canvas.toBuffer("image/png").toString("base64"),consent:true,provenance:{tool:"fixture",licenseStatus:"unknown"}})).record;
  record=await approveAsset("test",record.id,record.revision,{candidateId:record.candidates[0].id,confirmed:true,styleReviewed:true,acknowledgeLicense:true,notes:"test"});
  const p=previewAssetTransfer("test",record.id,record.revision,unity);imagePath=p.imagePath;
  record=transferAssetToUnity("test",record.id,record.revision,{workdir:unity,confirmed:true,previewHash:p.previewHash}).record;
  meta=path.join(unity,imagePath+".meta");fs.writeFileSync(meta,"guid: "+"a".repeat(32)+"\nTextureImporter:\n");
  const {name,...profile}=assetImportProfile("ui");
  current={...profile,path:imagePath,guid:"a".repeat(32),textureLoaded:true,spriteLoaded:false,width:16,height:16,textureType:"Default"};
  change={...profile,path:imagePath,guid:"a".repeat(32),textureLoaded:true,spriteLoaded:true,width:16,height:16};
  execution={roots:[fs.realpathSync.native(unity)],tools:[{name:"execute_code"}],release:vi.fn(),read:vi.fn(async()=>({structuredContent:{success:true,data:{staleness:{is_stale:false},compilation:{is_compiling:false},tests:{is_running:false},advice:{ready_for_tools:true},editor:{play_mode:{is_playing:false}}}}})),
    call:vi.fn(async(_server:string,_name:string,args:any)=>{
      const apply=args.code.includes("importer.SaveAndReimport()");
      if(apply)fs.appendFileSync(meta,"# Unity serialized settings\n");
      return {isError:false,text:JSON.stringify({success:true,data:{result:apply?change:current}})};
    })};mock.acquire.mockReset();mock.acquire.mockResolvedValue(execution);
});
afterEach(()=>{vi.unstubAllEnvs();fs.rmSync(temp,{recursive:true,force:true});});
const preview=()=>previewAssetUnitySettings("test",record.id,record.revision,input());
const apply=(p:any,extra={})=>applyAssetUnitySettings("test",record.id,record.revision,{...input(),previewHash:p.previewHash,confirmed:true,...extra});

it("확대 Sprite의 픽셀 밀도를 조회·적용·실측 기록에 유지한다",async()=>{
  await expect(previewAssetUnitySettings("test",record.id,record.revision,{...input(),pixelsPerUnit:0})).rejects.toThrow(/픽셀/);
  expect(mock.acquire).not.toHaveBeenCalled();
  current.spriteLoaded=true;
  current.textureType="Sprite";
  const p=await previewAssetUnitySettings("test",record.id,record.revision,{...input(),pixelsPerUnit:200});
  await expect(apply(p)).rejects.toThrow(/미리보기/);
  change.spritePixelsPerUnit=200;
  const {evidence}=await apply(p,{pixelsPerUnit:200});
  expect(execution.call.mock.calls.at(-1)[2].code).toContain("importer.spritePixelsPerUnit = 200;");
  expect(evidence.observed.spritePixelsPerUnit).toBe(200);
  const saved=readAsset("test",record.id);
  for(const report of [assetReviewReport(saved),assetVersionCsv(saved),transferLoadingSummary(saved,saved.transfers![0])]){
    expect(report).toContain("Sprite 픽셀/유닛 적용 전 100 → 적용 후 200");
  }
  expect(unitySizeSummary({...evidence,beforePixelsPerUnit:undefined,observed:{...evidence.observed,spritePixelsPerUnit:undefined}})).toContain("적용 전 미기록 → 적용 후 미기록");
  expect(unitySizeSummary({...evidence,observed:{...evidence.observed,spriteLoaded:false}})).not.toContain("픽셀/유닛");
});

it("조회만으로 메타·증거를 쓰지 않고 동의 뒤 실제 설정/로딩/파일 해시를 기록한다",async()=>{
  current.width = 32;
  const before=fs.readFileSync(meta,"utf8"),p=await preview();expect(fs.readFileSync(meta,"utf8")).toBe(before);expect(readAsset("test",record.id).unitySettings).toBeUndefined();
  const result=await apply(p);expect(result.evidence).toMatchObject({status:"import_settings_verified",sceneApplied:false,observed:{spriteLoaded:true}});expect(result.evidence.metaHash).not.toBe(result.evidence.beforeMetaHash);expect(result.record.unitySettings).toHaveLength(1);expect(execution.release).toHaveBeenCalledTimes(2);
  expect(assetReviewReport(readAsset("test",record.id))).toContain("원본 16×16 · 적용 전 32×16 · 적용 후 16×16");
  expect(unitySizeSummary({...result.evidence,sourceSize:undefined,beforeSize:undefined})).toBe("원본 미기록 · 적용 전 미기록 · 적용 후 16×16 · Sprite 픽셀/유닛 적용 전 미기록 → 적용 후 100");
});
it("미동의·프로필 주입은 MCP 호출 전 차단한다",async()=>{
  await expect(apply({}, {confirmed:false})).rejects.toThrow(/동의/);expect(mock.acquire).not.toHaveBeenCalled();
  await expect(previewAssetUnitySettings("test",record.id,record.revision,{...input(),profile:"Sprite; arbitraryCode()"})).rejects.toThrow(/선택/);expect(mock.acquire).not.toHaveBeenCalled();
});
it("같은 프로젝트·경로·이미지의 전송 이후 로딩만 복사 이력에 연결한다",async()=>{
  const { record: saved } = await apply(await preview());
  const transfer = saved.transfers![0];
  const report = assetReviewReport(saved).split("## Unity에서 확인한 이미지 크기")[1];
  expect(report).toContain("Unity 프로젝트 · " + path.basename(transfer.workdir));
  expect(report).not.toContain(transfer.workdir);
  expect(assetReviewReport(saved, { includeProjectPaths: true })).toContain("Unity 프로젝트 · " + transfer.workdir);
  expect(report).toContain("확인 파일과 해시가 같은 시안 · 시안 1 · test.png");
  const mismatch = { ...saved, unitySettings: saved.unitySettings!.map(item => ({ ...item, sha256: "0".repeat(64) })) };
  expect(assetReviewReport(mismatch)).toContain("확인 파일과 해시가 같은 시안 · 대장에서 찾을 수 없음");
  expect(transferLoadingSummary(saved, transfer)).toContain("Sprite 로딩 확인");
  const transfers = [transfer, { ...transfer, candidateId: undefined }, { ...transfer, sha256: "0".repeat(64) }];
  const [headings, row] = parseDataCsv(assetVersionCsv({ ...saved, transfers }));
  expect(row[headings.indexOf("시안 ID·해시 일치 Unity 복사 횟수")]).toBe("1");
  expect(row[headings.indexOf("마지막 Unity 상대 경로")]).toBe(transfer.imagePath);
  expect(row[headings.indexOf("마지막 복사 당시 확인 범위")]).toContain("Sprite 로딩 확인");
  for (const change of [{ workdir: temp }, { imagePath: "Assets/other.png" }, { sha256: "0".repeat(64) }, { at: saved.unitySettings![0].at + 1 }]) {
    expect(transferLoadingSummary(saved, { ...transfer, ...change })).toContain("확인 기록 없음");
  }
});
it("메타·승인 버전이 미리보기 뒤 바뀌면 변경 호출을 하지 않는다",async()=>{
  const p=await preview();fs.appendFileSync(meta,"# user changed\n");await expect(apply(p)).rejects.toThrow(/미리보기/);
  expect(execution.call.mock.calls.every((call:any)=>!call[2].code.includes("importer.SaveAndReimport()"))).toBe(true);
  await expect(previewAssetUnitySettings("test",record.id,1,input())).rejects.toThrow(/승인/);
});
it("이미지 원본 변경은 연결 전에 차단한다",async()=>{
  fs.writeFileSync(path.join(unity,imagePath),"changed");await expect(preview()).rejects.toThrow(/덮어/);expect(mock.acquire).not.toHaveBeenCalled();
});
it("다른 Editor 대상·Play 중·도구 누락은 쓰기 전에 거부한다",async()=>{
  execution.roots=[temp];await expect(preview()).rejects.toThrow(/프로젝트/);expect(execution.call).not.toHaveBeenCalled();
  execution.roots=[fs.realpathSync.native(unity)];execution.tools=[];await expect(preview()).rejects.toThrow(/도구/);
  execution.tools=[{name:"execute_code"}];execution.read.mockResolvedValue({structuredContent:{success:true,data:{editor:{play_mode:{is_playing:true}}}}});await expect(preview()).rejects.toThrow(/준비/);expect(execution.call).not.toHaveBeenCalled();
});
it.each(["textureLoaded","spriteLoaded","width","filterMode","guid"])("Unity 성공 응답에도 %s 불일치는 검증 성공으로 저장하지 않는다",async key=>{
  const p=await preview();change[key]=key==="width"?8:key==="filterMode"?"Point":false;
  await expect(apply(p)).rejects.toThrow();expect(readAsset("test",record.id).unitySettings).toBeUndefined();
});
it("응답 실패를 기록 성공으로 바꾸지 않고 실행 연결을 해제한다",async()=>{
  const p=await preview();execution.call.mockRejectedValueOnce(new Error("lost connection"));await expect(apply(p)).rejects.toThrow(/lost/);expect(readAsset("test",record.id).unitySettings).toBeUndefined();expect(execution.release).toHaveBeenCalledTimes(2);
});
it("복원은 과거 설정 증거를 보존하되 승인을 해제하고 손상된 증거는 거부한다",async()=>{
  const p=await preview(),result=await apply(p);
  const restored=rebindRestoredAsset(result.record,"test","restored");
  expect(restored.status).toBe("review");expect(restored.approval).toBeNull();expect(restored.unitySettings).toEqual(result.record.unitySettings);
  const damaged=structuredClone(result.record);damaged.unitySettings[0].profile=null;
  expect(()=>rebindRestoredAsset(damaged,"test","restored")).toThrow(/설정 기록/);
});
