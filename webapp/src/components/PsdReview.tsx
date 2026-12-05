import type {PsdSource} from "../lib/psd-review";
import {compareLayers,psdSummary} from "../lib/psd-review";
export function PsdReview({after,before,raster}:{raster:{width:number;height:number};after:PsdSource;before?:PsdSource}){
  const baseline=before?.psd?.state==="parsed"?before.psd:undefined;
  const info=after.psd;
  return <details className="mt-2 rounded-lg border p-3" aria-label="PSD 레이어 검사">
    <summary>PSD 원본 검사 · {psdSummary(after)}</summary>
    <p>현재 · {after.name} / 기준 · {psdSummary(before)||"PSD 없음"}</p>
    {info?.state==="parsed"?<>
      <p>레이어 ID 또는 이름으로 짝을 찾고 개별 기록과 압축된 채널을 비교합니다. 순서·상위 그룹 효과·최종 픽셀은 비교하지 않습니다.</p>
      {(info.width!==raster.width||info.height!==raster.height)&&<p>납품 이미지({raster.width}×{raster.height})와 원본 크기가 다릅니다. 내보내기 배율과 버전을 확인하세요.</p>}
      {info.count<2&&<p>별도 레이어가 두 개 미만입니다. 아티스트에게 분리된 원본이 있는지 확인하세요.</p>}
      <div className="overflow-auto max-h-80"><table className="w-full text-left">
        <thead><tr><th>레이어</th><th>자체 표시</th><th>크기</th><th>기준과 비교</th></tr></thead>
        <tbody>{compareLayers(info,baseline).map(({item,change,prior},index)=><tr key={index}>
          <td className="break-all">{!!item.section&&"그룹 · "}{prior && prior.name!==item.name && prior.name+" → "}{item.name}{item.id!==undefined&&" #"+item.id}</td>
          <td>{prior && prior.hidden!==item.hidden && (prior.hidden?"숨김 → ":"표시 → ")}{item.hidden?"숨김":"표시"}</td><td>{item.width}×{item.height}</td><td>{change}</td>
        </tr>)}</tbody>
      </table></div>
    </>:<p>일반 8비트 PSD의 레이어 기록 512개까지 확인합니다. 지원 범위나 파일 손상 여부를 원본 편집기에서 확인하세요.</p>}
    <p>실제 편집 가능성, AI 사용 여부, 사용 권한은 별도로 확인해야 합니다.</p>
  </details>;
}
