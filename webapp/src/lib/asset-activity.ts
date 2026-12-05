import type {AssetSummary} from "../../server/asset-summary.mjs";
export const assetLabels={draft:"명세 저장됨",review:"시안 검토 필요",approved:"사용자 승인됨"};
export type AssetNotice={asset:AssetSummary;message:string};
export function assetTransitions(previous:Map<string,AssetSummary>,current:AssetSummary[]):AssetNotice[]{
  const changes:AssetNotice[]=[];
  for(const asset of current){
    const key=`${asset.project}/${asset.id}`,before=previous.get(key);
    if(before&&asset.revision<=before.revision)continue;
    previous.set(key,asset);
    if(!before)continue;
    let message="";
    if(asset.settingsId&&asset.settingsId!==before.settingsId)message="Unity 설정·로딩 확인 기록이 저장됐습니다. 장면 적용은 별도입니다.";
    else if(asset.transferAt&&asset.transferAt!==before.transferAt)message="Unity 폴더에 원본을 보존했습니다. 실제 로딩·장면 적용은 별도입니다.";
    else if(asset.status==="approved"&&before.status!=="approved")message="시안을 승인했습니다. Unity 가져오기와 검증 기록을 확인하세요.";
    else if(asset.generation?.status==="failed"&&(before.generation?.status!=="failed"||before.generation.id!==asset.generation.id))message="시안 생성 실패가 기록됐습니다. 상태를 확인하세요.";
    else if(asset.candidates>before.candidates)message="새 시안을 보존했습니다. 규격·스타일·라이선스 검토가 필요합니다.";
    if(message)changes.push({asset,message});
  }
  return changes;
}
export function validAssetTarget(value:unknown):value is {project:string;id:string;commentVersion?:string;meshVersion?:string;imageVersion?:string}{
  const target=value as {project?:unknown;id?:unknown;commentVersion?:unknown;meshVersion?:unknown;imageVersion?:unknown}|null;
  return !!target&&typeof target.project==="string"&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(target.project)&&typeof target.id==="string"&&/^asset-[a-f0-9-]{36}$/.test(target.id) && [target.commentVersion, target.meshVersion, target.imageVersion].every(id => id === undefined || typeof id === "string" && /^image-[a-f0-9]{64}$/.test(id));
}
export function readImageReference(text: string) {
  const parts = text.trim().split("/");
  if (parts.length !== 3) return null;
  const [project, id, imageVersion] = parts;
  return validAssetTarget({ project, id, imageVersion }) ? { project, id, imageVersion } : null;
}
export function openAssetResult(project:string,id:string,version?:string | {meshVersion:string} | {imageVersion:string}){
  const detail = {project,id,...(typeof version === "string" ? {commentVersion:version} : version)};
  if(validAssetTarget(detail))window.dispatchEvent(new CustomEvent("ve:open-asset",{detail}));
}
