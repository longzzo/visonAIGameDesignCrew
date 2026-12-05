import {createHash} from "node:crypto";
import {parseLayerRecords} from "../shared/psd-records.mjs";

export function inspectPsdLayers(data){
  if(data.length>4194304)return {state:"unknown"};
  const result=parseLayerRecords(data);
  if(result.state!=="parsed")return result;
  const layers=result.layers.map(({record,payload,...metadata})=>({
    ...metadata,hash:createHash("sha256").update(record).update(payload).digest("hex")
  }));
  return {...result,layers};
}
