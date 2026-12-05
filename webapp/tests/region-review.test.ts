import {expect,it} from "vitest";
import {regionMetrics,regionLoss} from "../src/components/RegionReview";
it("같은 크기에서 밝기와 경계 소실을 구분하고 단색 변화는 경고하지 않는다",()=>{
 const data=Uint8ClampedArray.from(Array.from({length:16},(_,i)=>i%2?[200,200,200,255]:[0,0,0,255]).flat());
 const a=regionMetrics(data,4);
 expect(a).toEqual({range:200,edges:12});
 const blank={range:0,edges:0};
 expect(regionLoss(a,blank)).toBe("명암·윤곽");
 expect(regionLoss(a,{range:100,edges:3})).toBe("윤곽");
 expect(regionLoss(a,a)).toBe("");
 expect(regionLoss(blank,blank)).toBe("");
 data[3]=0;expect(()=>regionMetrics(data,4)).toThrow("투명");
});
