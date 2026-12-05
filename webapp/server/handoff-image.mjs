import crypto from "node:crypto";
import { createCanvas, loadImage } from "@napi-rs/canvas";

const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const fail = () => { throw new Error("이미지 형식·파일 크기를 확인하세요. 정상적인 정적 PNG·JPEG, 8192px 이하·1천만 픽셀 이하만 지원합니다."); };
let decoding = false;

/** 확장자나 브라우저 MIME을 신뢰하지 않고 디코딩 전에 픽셀 상한을 검사한다. */
export function imageHeader(bytes) {
  let mime, width, height;
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") {
    mime = "image/png";
    let offset = 8, end = false;
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset), type = bytes.toString("ascii", offset + 4, offset + 8);
      if (length > bytes.length - offset - 12 || type === "acTL") fail();
      if (offset === 8) {
        if (type !== "IHDR" || length !== 13) fail();
        width = bytes.readUInt32BE(offset + 8); height = bytes.readUInt32BE(offset + 12);
      }
      offset += length + 12;
      if (type === "IEND") { if (length || offset !== bytes.length) fail(); end = true; break; }
    }
    if (!end) fail();
  } else if (bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9) {
    mime = "image/jpeg";
    let offset = 2;
    while (offset < bytes.length) {
      if (bytes[offset++] !== 0xff) fail();
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || marker >= 0xd0 && marker <= 0xd7) continue;
      if (offset + 2 > bytes.length) fail();
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) fail();
      if ([0xc0, 0xc1, 0xc2].includes(marker)) {
        if (length < 8 || width !== undefined) fail();
        height = bytes.readUInt16BE(offset + 3); width = bytes.readUInt16BE(offset + 5);
      }
      offset += length;
    }
  } else fail();
  if (!width || !height || width > 8192 || height > 8192 || width * height > 10_000_000) fail();
  return { mime, width, height };
}

/** 에셋 검수 전용. 원본을 변경하지 않고 실제 알파 픽셀과 대표 색을 확인한다. */
export async function inspectAssetRaster(base64) {
  if (typeof base64 !== "string" || base64.length > 5_592_408 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error("시안은 PNG·JPEG, 최대 4 MiB까지 지원합니다.");
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length || bytes.length > 4 * 1024 * 1024 || bytes.toString("base64") !== base64) throw new Error("시안의 인코딩·크기를 확인하세요.");
  const header = imageHeader(bytes);
  if (decoding) throw new Error("다른 이미지를 확인 중입니다. 잠시 후 다시 시도하세요.");
  decoding = true;
  try {
    const decoded = await loadImage(bytes);
    if (decoded.width !== header.width || decoded.height !== header.height) throw new Error("이미지 디코딩 규격이 일치하지 않습니다.");
    const canvas = createCanvas(header.width, header.height), context = canvas.getContext("2d");
    context.drawImage(decoded, 0, 0);
    const rgba = context.getImageData(0, 0, header.width, header.height).data;
    let transparentPixels = 0, visiblePixels = 0;
    const colors = new Map();
    const stride = Math.max(1, Math.floor(header.width * header.height / 20_000));
    for (let pixel = 0; pixel < header.width * header.height; pixel++) {
      const at = pixel * 4;
      if (rgba[at + 3] < 255) transparentPixels++;
      if (rgba[at + 3] > 0) visiblePixels++;
      if (pixel % stride === 0 && rgba[at + 3] > 127) {
        const color = "#" + [rgba[at], rgba[at + 1], rgba[at + 2]].map(n => n.toString(16).padStart(2, "0")).join("");
        colors.set(color, (colors.get(color) || 0) + 1);
      }
    }
    return { ...header, bytes: bytes.length, sha256: sha(bytes), transparentPixels, visiblePixels,
      sampledColors: [...colors].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([color]) => color) };
  } finally { decoding = false; }
}

function sourcePoint(source, messages) {
  const message = messages.find(item => item.id === source?.messageId);
  if (!message || !Number.isSafeInteger(source.line) || source.line < 1 || source.line > message.text.split(/\r?\n/).length) throw new Error("이미지가 첨부된 원문 메시지·줄을 선택하세요.");
  return { messageId: message.id, line: source.line };
}
function text(value, maximum, optional = false) {
  if (typeof value !== "string" || value.length > maximum || /[\0\uFFFD]/.test(value) || !optional && !value.trim()) throw new Error("이미지 이름·메모를 확인하세요.");
  return value.trim();
}
function imageInput(input, messages) {
  const source = sourcePoint(input?.source, messages);
  const name = text(input?.name, 160), note = text(input?.note ?? "", 2000, true);
  const base64 = input?.base64;
  if (typeof base64 !== "string" || !base64.length || base64.length > 1_398_104 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) fail();
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > 1024 * 1024 || bytes.toString("base64") !== base64) fail();
  const header = imageHeader(bytes), sha256 = sha(bytes);
  return { attachment: { id: `image-${sha(JSON.stringify([sha256, source]))}`, name, note, source, base64, bytes: bytes.length, sha256,
    ...header, status: "unverified" }, bytes };
}

export async function prepareHandoffImage(input, messages) {
  const result = imageInput(input, messages);
  if (decoding) throw new Error("다른 이미지의 규격을 확인 중입니다. 잠시 후 다시 시도하세요.");
  decoding = true;
  try {
    const decoded = await loadImage(result.bytes);
    if (decoded.width !== result.attachment.width || decoded.height !== result.attachment.height) fail();
  } catch { fail(); }
  finally { decoding = false; }
  return result.attachment;
}

export function validateHandoffImages(attachments, messages) {
  if (attachments === undefined) return [];
  if (!Array.isArray(attachments) || attachments.length > 4) throw new Error("인수인계 이미지 첨부는 최대 4개입니다.");
  const seen = new Set();
  for (const item of attachments) {
    const { attachment } = imageInput(item, messages);
    if (seen.has(attachment.id) || Object.keys(attachment).some(key => key === "source"
      ? JSON.stringify(item.source) !== JSON.stringify(attachment.source) : item[key] !== attachment[key])) throw new Error("첨부 이미지의 출처·내용·규격 무결성 확인에 실패했습니다.");
    seen.add(attachment.id);
  }
  return attachments;
}
