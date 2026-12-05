import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import type { BuildAssetInventory, BuildBundle, BuildResult, BuildTarget, PackedAsset } from "../shared/build-workers.ts";

export const BUILD_PACKAGE_TYPE = "application/vnd.vision-engine.windows-build";
const MAX_BODY = 512 * 1024 * 1024;
const MAX_MANIFEST = 256 * 1024;
const INVENTORY_FILE = "packed-assets.json";
const roots = new Set(["Emberkeeper.exe", "UnityPlayer.dll", "UnityCrashHandler64.exe", "GameAssembly.dll", "build-result.txt", INVENTORY_FILE]);
const folders = new Set(["Emberkeeper_Data", "MonoBleedingEdge", "D3D12"]);
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

export class BuildPackageError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

class BodyReader {
  private pending: Buffer = Buffer.alloc(0);
  private readonly iterator: AsyncIterator<Buffer>;
  constructor(request: IncomingMessage) { this.iterator = request[Symbol.asyncIterator](); }
  async pull(max: number) {
    if (!this.pending.length) {
      const chunk = await this.iterator.next();
      if (chunk.done) throw new BuildPackageError(400, "패키지 전송이 완료되기 전에 끝났습니다.");
      this.pending = chunk.value;
    }
    const result = this.pending.subarray(0, max);
    this.pending = this.pending.subarray(result.length);
    return result;
  }
  async exact(bytes: number) {
    const content = Buffer.alloc(bytes);
    for (let position = 0; position < bytes;) {
      const chunk = await this.pull(bytes - position);
      chunk.copy(content, position);
      position += chunk.length;
    }
    return content;
  }
  async end() {
    if (this.pending.length || !(await this.iterator.next()).done) throw new BuildPackageError(400, "빌드 패키지에 예상하지 않은 데이터가 있습니다.");
  }
}

function fileEntries(input: unknown): { name: string; bytes: number; sha256: string }[] {
  if (!Array.isArray(input) || !input.length || input.length > 1024) throw new BuildPackageError(400, "빌드 파일 목록을 확인하세요.");
  const known = new Set<string>();
  const directories = new Map<string, string>();
  const files = input.map((entry: { name?: unknown; bytes?: unknown; sha256?: unknown } | null) => {
    const { name, bytes, sha256 } = entry || {};
    if (typeof name !== "string" || Buffer.byteLength(name) > 240 || Buffer.from(name).toString("utf8") !== name || typeof bytes !== "number"
      || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_BODY || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new BuildPackageError(400, "빌드 파일명·크기·해시를 확인하세요.");
    }
    const parts = name.split("/");
    if (parts.some(part => !part || /[\x00-\x1f\x7f<>:"\\|?*\uFFFD]/.test(part) || /[ .]$/.test(part)
      || /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))
      || (parts.length === 1 ? !roots.has(name) : !folders.has(parts[0]))) {
      throw new BuildPackageError(400, "허용된 Windows Player 출력만 가져올 수 있습니다.");
    }
    const key = name.normalize("NFC").toLowerCase();
    if (known.has(key) || directories.has(key)) throw new BuildPackageError(400, "중복된 빌드 파일 경로입니다.");
    known.add(key);
    let prefix = "";
    for (const part of parts.slice(0, -1)) {
      prefix = (prefix ? prefix + "/" : "") + part;
      const key = prefix.normalize("NFC").toLowerCase();
      if (known.has(key) || (directories.has(key) && directories.get(key) !== prefix)) {
        throw new BuildPackageError(400, "빌드 파일과 폴더 경로가 겹칩니다.");
      }
      directories.set(key, prefix);
    }
    return { name, bytes, sha256 };
  });
  const build = files.find(entry => entry.name === "build-result.txt");
  const inventory = files.find(entry => entry.name === INVENTORY_FILE);
  if (!build || build.bytes > 8192 || (inventory && inventory.bytes > MAX_MANIFEST)
    || !known.has("emberkeeper.exe") || !known.has("unityplayer.dll") || !directories.has("emberkeeper_data")) {
    throw new BuildPackageError(400, "Windows 실행 파일·게임 데이터·빌드 보고서가 모두 필요합니다.");
  }
  return files;
}

function readInventory(bytes: Buffer, buildGuid: string, sha256: string): BuildAssetInventory {
  let parsed: { schema?: unknown; buildGuid?: unknown; assets?: unknown } | null;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new BuildPackageError(422, "Unity 수록 에셋 목록 JSON을 읽을 수 없습니다."); }
  if (parsed?.schema !== 1 || parsed.buildGuid !== buildGuid || !Array.isArray(parsed.assets) || parsed.assets.length > 1024) {
    throw new BuildPackageError(422, "수록 에셋 목록의 빌드 GUID·형식·항목 수를 확인하세요.");
  }
  const paths = new Set<string>();
  const assets = parsed.assets.map((row: Partial<PackedAsset> | null) => {
    const { path, guid, sha256 } = row || {};
    if (typeof path !== "string" || !path.startsWith("Assets/") || Buffer.byteLength(path) > 240 || Buffer.from(path).toString("utf8") !== path
      || path.split("/").some(part => !part || /^[.]{1,2}$/.test(part) || /[\x00-\x1f\x7f<>:"\\|?*\uFFFD]/.test(part))
      || typeof guid !== "string" || !/^[a-f0-9]{32}$/.test(guid) || /^0+$/.test(guid) || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new BuildPackageError(422, "수록 에셋의 Unity 경로·GUID·SHA-256을 확인하세요.");
    }
    const key = path.normalize("NFC").toLowerCase();
    if (paths.has(key)) throw new BuildPackageError(422, "수록 에셋 경로가 중복되었습니다.");
    paths.add(key);
    return { path, guid, sha256 };
  });
  return { sha256, assets };
}

export async function receiveBuildPackage(request: IncomingMessage, file: string, target: BuildTarget,
  normalizeResult: (input: unknown) => BuildResult): Promise<{ bundle: BuildBundle; proof: BuildResult; inventory?: BuildAssetInventory }> {
  if (request.headers["content-type"] !== BUILD_PACKAGE_TYPE) throw new BuildPackageError(415, "Windows 빌드 패키지 요청을 확인하세요.");
  const size = Number(request.headers["content-length"]);
  if (!Number.isSafeInteger(size) || size <= 4 || size > MAX_BODY) throw new BuildPackageError(413, "빌드 패키지는 512 MiB까지 전송할 수 있습니다.");
  const reader = new BodyReader(request);
  const manifestLength = (await reader.exact(4)).readUInt32LE();
  if (manifestLength < 2 || manifestLength > MAX_MANIFEST || manifestLength + 4 > size) throw new BuildPackageError(400, "빌드 파일 목록 크기를 확인하세요.");
  let manifest;
  try { manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await reader.exact(manifestLength))); }
  catch { throw new BuildPackageError(400, "빌드 파일 목록 JSON을 읽을 수 없습니다."); }
  const proof = normalizeResult(manifest?.result);
  if (proof.outcome !== "succeeded") throw new BuildPackageError(400, "완료한 Windows 빌드 패키지를 확인하세요.");
  const entries = fileEntries(manifest?.files);
  if (entries.reduce((total, entry) => total + entry.bytes, 4 + manifestLength) !== size) {
    throw new BuildPackageError(400, "패키지 크기와 빌드 파일 목록이 일치하지 않습니다.");
  }
  const playerData = crypto.createHash("sha256");
  for (const entry of entries) {
    if (entry.name.startsWith("Emberkeeper_Data/")) playerData.update(entry.name + "\0" + entry.sha256 + "\n");
  }
  if (entries.find(entry => entry.name === "Emberkeeper.exe")?.sha256 !== proof.artifactSha256 || playerData.digest("hex") !== proof.playerDataSha256) {
    throw new BuildPackageError(422, "실행 파일 또는 게임 데이터 지문이 빌드 결과와 다릅니다.");
  }

  const output = await fs.promises.open(file, "wx");
  const digest = crypto.createHash("sha256");
  let position = 0;
  const write = async (data: Buffer) => {
    await output.writeFile(data);
    digest.update(data);
    position += data.length;
  };
  const directory: Buffer[] = [];
  let declaredInventoryHash: string | undefined;
  let inventory: BuildAssetInventory | undefined;
  try {
    for (const entry of entries) {
      const name = Buffer.from(entry.name, "utf8");
      const offset = position;
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0808, 6);
      local.writeUInt16LE(33, 12);
      local.writeUInt16LE(name.length, 26);
      await write(local);
      await write(name);
      const hash = crypto.createHash("sha256");
      const report: Buffer[] = [];
      let crc = 0xffffffff;
      for (let remaining = entry.bytes; remaining > 0;) {
        const chunk = await reader.pull(remaining);
        if (entry.name === "build-result.txt" || entry.name === INVENTORY_FILE) report.push(chunk);
        hash.update(chunk);
        for (const byte of chunk) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
        await write(chunk);
        remaining -= chunk.length;
      }
      crc = (crc ^ 0xffffffff) >>> 0;
      if (hash.digest("hex") !== entry.sha256) throw new BuildPackageError(422, "전송된 빌드 파일의 SHA-256이 일치하지 않습니다.");
      if (entry.name === "build-result.txt") {
        const text = Buffer.concat(report).toString("utf8");
        if (text.match(/^BuildGUID=([a-f0-9]{32})\r?$/m)?.[1] !== proof.buildGuid
          || text.match(/^Unity=(\S+)\r?$/m)?.[1] !== target.unity) {
          throw new BuildPackageError(422, "빌드 보고서의 GUID 또는 Unity 버전이 작업과 다릅니다.");
        }
        const bindings = [...text.matchAll(/^PackedAssetsSHA256=(.*)\r?$/gm)];
        if (bindings.length > 1 || (bindings.length === 1 && !/^[a-f0-9]{64}$/.test(bindings[0][1]))) {
          throw new BuildPackageError(422, "빌드 보고서의 수록 에셋 목록 지문을 확인하세요.");
        }
        declaredInventoryHash = bindings[0]?.[1];
      } else if (entry.name === INVENTORY_FILE) {
        inventory = readInventory(Buffer.concat(report), proof.buildGuid!, entry.sha256);
      }
      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, 4);
      descriptor.writeUInt32LE(entry.bytes, 8);
      descriptor.writeUInt32LE(entry.bytes, 12);
      await write(descriptor);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0x0808, 8);
      central.writeUInt16LE(33, 14);
      central.writeUInt32LE(crc, 16);
      central.writeUInt32LE(entry.bytes, 20);
      central.writeUInt32LE(entry.bytes, 24);
      central.writeUInt16LE(name.length, 28);
      central.writeUInt32LE(offset, 42);
      directory.push(central, name);
    }
    if (inventory?.sha256 !== declaredInventoryHash) {
      throw new BuildPackageError(422, "빌드 보고서와 수록 에셋 목록의 지문이 일치하지 않습니다.");
    }
    await reader.end();
    const centralStart = position;
    for (const header of directory) await write(header);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(position - centralStart, 12);
    end.writeUInt32LE(centralStart, 16);
    await write(end);
    await output.sync();
  } finally { await output.close(); }
  return { bundle: { bytes: position, sha256: digest.digest("hex"), fileCount: entries.length }, proof, inventory };
}
