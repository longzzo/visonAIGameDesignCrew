import type { AssetRecord, AssetImage } from "../server/asset-store.mjs";

export const methods = { human_made: "사람이 수정", mixed: "AI와 사람이 함께 수정", ai_generated: "AI 생성", unknown: "확인 전" };
export function makeRequest(record: AssetRecord, image: AssetImage, brief: string) {
  return { kind: "ve-art-request-1", title: record.spec.title, version: record.candidates.indexOf(image) + 1, brief,
    key: { project: record.project, id: record.id, spec: record.specHash, revision: record.revision, parent: image.id },
    mime: image.raster.mime, base64: image.base64 };
}
export async function matchRequest(bytes: ArrayBuffer, record: AssetRecord, image: AssetImage,
  reply: { requestSha?: string; revision: number }) {
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2,"0")).join("");
  if (sha !== reply.requestSha) throw Error("다른 요청 파일입니다. 보낸 원본을 선택하세요.");
  const data = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  const expected = makeRequest(record,image,"");
  expected.key.revision = reply.revision;
  if (data?.kind !== expected.kind || data.base64 !== image.base64 || data.mime !== expected.mime ||
      Object.entries(expected.key).some(([k,v]) => data.key?.[k] !== v) ||
      typeof data.brief !== "string" || data.brief.length > 2000)
    throw Error("요청과 대장의 정보가 다릅니다.");
  return {sha, brief: data.brief as string};
}

function required(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw Error("회신의 필수 내용이나 파일 크기를 확인하세요.");
  return value.trim();
}
export async function readReply(text: string, record: AssetRecord, image: AssetImage) {
  const data = JSON.parse(text);
  if (data?.kind !== "ve-art-reply-1") throw Error("리터치 회신 JSON을 선택하세요.");
  const key = data.key;
  if (key?.project !== record.project || key.id !== record.id) throw Error("다른 프로젝트 또는 에셋의 회신입니다.");
  if (key.spec !== record.specHash || !Number.isSafeInteger(key.revision) || key.revision < 1 || key.revision > record.revision)
    throw Error("대장 규격이나 개정이 호환되지 않습니다. 현재 대장에서 다시 요청하세요.");
  if (key.parent !== image.id || key.parent !== "image-" + image.raster.sha256) throw Error("기준 시안이 다릅니다. 요청할 때 선택한 시안을 확인하세요.");
  const artist = required(data.artist, 160), notes = required(data.notes, 2000), name = required(data.name, 240);
  if (!/\.(png|jpe?g)$/i.test(name) || /[\\/:\x00-\x1f]/.test(name)) throw Error("PNG·JPEG 파일 이름을 확인하세요.");
  const origin = required(data.origin, 32) as keyof typeof methods;
  if (!Object.prototype.hasOwnProperty.call(methods, origin)) throw Error("제작 방식이 올바르지 않습니다.");
  const base64 = required(data.base64, 5592408);
  const raw = atob(base64);
  if (raw.length > 4194304 || btoa(raw) !== base64) throw Error("이미지 크기나 인코딩 오류");
  const png = /\.png$/i.test(name);
  if (!raw.startsWith(png ? "\x89PNG\r\n\x1a\n" : "\xff\xd8\xff")) throw Error("파일 형식과 확장자가 다릅니다.");
  const bytes = Uint8Array.from(raw, ch => ch.charCodeAt(0));
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2,"0")).join("");
  if (sha !== data.sha) throw Error("수정 이미지와 회신 해시가 다릅니다.");
  if (record.candidates.some(candidate => candidate.raster.sha256 === sha)) throw Error("이미 등록된 시안입니다.");
  const requestSha: string | undefined = data.requestSha;
  if (requestSha !== undefined && (typeof requestSha !== "string" || !/^[0-9a-f]{64}$/.test(requestSha))) throw Error("요청 해시 오류");
  return { requestSha, artist, notes, name, origin, sha, base64, revision: Number(key.revision), mime: png ? "image/png" : "image/jpeg" };
}
