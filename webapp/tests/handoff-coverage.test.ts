import {expect,it} from "vitest";
import {auditLines} from "../src/components/HandoffCoverage";
it("출처가 겹치면 한 줄로 집계하고 빈 줄과 AI 발화는 기본 집계에서 제외한다",()=>{
 const messages=[{id:"u",role:"user",text:"A\r\n \nB\nC"},{id:"a",role:"assistant",text:"done"},{id:"m",role:"unknown",text:"D"}];
 const items=[1,1,3].map((line,i)=>({id:String(i),source:{messageId:"u",line}}));
 const audit=auditLines(messages,items,["0"],false);
 expect(audit.counts).toEqual([2,1,1]);
 expect(audit.rows[2]).toMatchObject({messageId:"u",line:4,text:"C",status:0});
 expect(auditLines(messages,items,[],true).counts).toEqual([3,2,0]);
});
