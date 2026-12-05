import {expect,test} from "vitest";
import {samplePsd} from "./psd-fixture.mjs";
import {inspectPsdLayers} from "../server/psd-layers.mjs";
import {compareLayers} from "../src/lib/psd-review";

test("retains Korean names and flags and identifies a changed channel",()=>{
  const old=inspectPsdLayers(samplePsd());
  expect(old).toMatchObject({state:"parsed",count:2,layers:[{name:"배경",hidden:false},{name:"예고",hidden:true}]});
  const next=inspectPsdLayers(samplePsd([{name:"배경",value:60},{name:"예고",value:141,hidden:true}]));
  expect(compareLayers(next,old).map(r=>r.change)).toEqual(["기록 동일","기록 변경"]);
  const duplicate=inspectPsdLayers(samplePsd([{name:"a",id:1},{name:"b",id:1}]));
  expect(compareLayers(duplicate,old)[0].change).toBe("중복 · 비교 보류");
});
test("folder boundary records do not count as image layers",()=>{
  const info=inspectPsdLayers(samplePsd([{section:3,name:"end"},{name:"light"},{section:1,name:"folder"}]));
  expect(info).toMatchObject({state:"parsed",count:1,groups:1});
});
test("a flat document is distinct from unsupported or truncated input",()=>{
  expect(inspectPsdLayers(samplePsd([]))).toMatchObject({state:"parsed",count:0});
  const data=samplePsd();
  for(let n=0;n<data.length;n++)expect(inspectPsdLayers(data.subarray(0,n)).state).toBe("unknown");
  for(const [offset,value] of [[22,16],[42,513],[44,32767],[62,127]]){
    const bad=Buffer.from(data);bad.writeUInt16BE(value,offset);
    if(offset===62)bad.writeUInt32BE(0xffffffff,64);
    expect(inspectPsdLayers(bad).state).toBe("unknown");
  }
});
