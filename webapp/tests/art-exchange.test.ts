import { it, expect } from "vitest";
import { createHash } from "node:crypto";
import { makeRequest, matchRequest, readReply } from "../shared/art-exchange";
import type { AssetRecord } from "../server/asset-store.mjs";

it("회신을 정확한 시안에만 연결하고 승인·사용권 주장을 가져오지 않는다", async () => {
  const record = { project:"demo", id:"ledger", revision:5, specHash:"spec", spec:{title:"test"},
    candidates:[{id:"image-old",raster:{sha256:"old",mime:"image/png"},base64:"original"}],
    history:["private"], references:["private"] } as unknown as AssetRecord;
  const parent = record.candidates[0];
  const request = makeRequest(record,parent,"brief");
  expect(JSON.stringify(request)).not.toContain("private");
  // 헤더와 해시를 검사한다. 실제 이미지 디코딩은 대장 등록 단계에서 수행한다.
  const bytes = Buffer.from("89504e470d0a1a0a","hex");
  const data = {kind:"ve-art-reply-1",key:request.key,artist:"a",notes:"n",origin:"unknown",name:"a.png",
    base64:bytes.toString("base64"),sha:createHash("sha256").update(bytes).digest("hex"),approval:true,licenseStatus:"user_confirmed"};
  const parse = (patch:object) => readReply(JSON.stringify({...data,...patch}),record,parent);
  const item = await parse({key:{...data.key,revision:4}});
  const bytesOf = (brief:string) => new TextEncoder().encode(JSON.stringify({...request,brief})).buffer;
  const sha = createHash("sha256").update(new Uint8Array(bytesOf("색 변경"))).digest("hex");
  const reply = await parse({requestSha:sha});
  expect(await matchRequest(bytesOf("색 변경"),record,parent,reply)).toEqual({sha,brief:"색 변경"});
  await expect(matchRequest(bytesOf("선 변경"),record,parent,reply)).rejects.toThrow("다른 요청");
  await expect(matchRequest(bytesOf("색 변경"),record,parent,{...reply,revision:4})).rejects.toThrow("정보");
  expect(item.requestSha).toBeUndefined();
  await expect(parse({requestSha:[] })).rejects.toThrow("해시");
  expect(item.revision).toBe(4);
  expect(item).not.toHaveProperty("approval");
  expect(item).not.toHaveProperty("licenseStatus");
  for (const key of ["project","id","spec","parent","revision"])
    await expect(parse({key:{...data.key,[key]:"other"}})).rejects.toThrow();
  for (const patch of [{sha:"fake"},{name:"../a.png"},{name:"a.jpg"},{origin:"constructor"}])
    await expect(parse(patch)).rejects.toThrow();
});
