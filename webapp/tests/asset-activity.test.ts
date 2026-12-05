import {expect,it} from "vitest";
import {assetTransitions,validAssetTarget} from "../src/lib/asset-activity";
import {summarizeAsset,type AssetSummary} from "../server/asset-summary.mjs";
const item=(patch:Partial<AssetSummary>={}):AssetSummary=>({id:"asset-12345678-1234-1234-1234-123456789abc",project:"one",revision:1,title:"아이콘",status:"draft",updatedAt:1,candidates:0,generation:null,transferAt:null,settingsId:null,settingsAt:null,...patch});
it("첫 조회의 과거 완료와 중복·역순 응답은 새 완료 알림이 아니다",()=>{
  const previous=new Map();expect(assetTransitions(previous,[item({revision:4,status:"approved"})])).toEqual([]);
  expect(assetTransitions(previous,[item({revision:3,status:"review"})])).toEqual([]);
  expect(assetTransitions(previous,[item({revision:4,status:"approved"})])).toEqual([]);
  expect(assetTransitions(previous,[item({revision:5,status:"approved",transferAt:3})])[0].message).toContain("실제 로딩·장면 적용은 별도");
});
it("시안 생성 요청·대기·불명 상태는 완료가 아니며 수집된 새 시안만 검토 알림을 만든다",()=>{
  const previous=new Map();assetTransitions(previous,[item()]);
  for(const [index,status] of ["submitting","queued","unknown"].entries())expect(assetTransitions(previous,[item({revision:index+2,generation:{id:"job",status:status as any}})])).toEqual([]);
  const result=assetTransitions(previous,[item({revision:5,status:"review",candidates:1,generation:{id:"job",status:"collected"}})]);
  expect(result[0].message).toContain("검토가 필요");
});
it("생성 실패와 Unity 설정 확인을 성공/장면 완료로 뭉개지 않는다",()=>{
  const previous=new Map();assetTransitions(previous,[item()]);
  expect(assetTransitions(previous,[item({revision:2,generation:{id:"job",status:"failed"}})])[0].message).toContain("실패");
  expect(assetTransitions(previous,[item({revision:3,settingsId:"proof",settingsAt:2})])[0].message).toContain("장면 적용은 별도");
});
it("프로젝트별 동일 ID를 구분하고 다른 프로젝트 완료 위치를 보존한다",()=>{
  const previous=new Map();assetTransitions(previous,[item(),item({project:"two"})]);
  const result=assetTransitions(previous,[item({project:"two",revision:2,status:"approved"})]);
  expect(result[0].asset.project).toBe("two");expect(previous.get(`one/${item().id}`)?.status).toBe("draft");
});
it("에셋 경로·URL·누락 인자를 결과 열기 대상으로 받지 않는다",()=>{
  expect(validAssetTarget(item())).toBe(true);
  for(const input of [null,{}, {project:"../outside",id:item().id},{project:"one",id:"https://example.com"},{project:"one",id:3}])expect(validAssetTarget(input)).toBe(false);
});
it("목록 요약에는 원본 이미지·프롬프트·절대 경로를 전송하지 않는다",()=>{
  const summary=summarizeAsset({...item(),spec:{title:"아이콘",brief:"비공개 프롬프트"},candidates:[{id:"sample",base64:"IMAGE_BYTES",provenance:{licenseStatus:"unknown"}}],transfers:[{at:8,workdir:"D:\\private"}],generation:{jobId:"job",status:"queued",settings:{prompt:"SECRET"}}} as any);
  expect(summary).toMatchObject({candidates:1,transferAt:8,generation:{id:"job",status:"queued"}});
  expect(JSON.stringify(summary)).not.toMatch(/SECRET|IMAGE_BYTES|private|비공개/);
});


it("리터치 계보의 제한을 요약하되 다른 원본의 권리에는 영향을 주지 않는다", () => {
  const image = (id: string, status: string, parentId?: string) => ({
    id, provenance: { licenseStatus: status }, ...(parentId ? { retouch: { parentId } } : {}),
  });
  const record = { ...item(), spec: { title: "권리 검토" }, candidates: [
    image("원본A", "restricted"), image("중간", "unknown", "원본A"), image("최종", "user_confirmed", "중간"),
    image("원본B", "unknown"), image("수정B", "user_confirmed", "원본B"), image("원본C", "user_confirmed"),
  ] };
  expect(summarizeAsset(record as any).licenseCounts).toEqual({ restricted: 3, unknown: 2, user_confirmed: 1 });
});
