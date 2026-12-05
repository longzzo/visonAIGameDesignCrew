import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assetReviewReport } from "../src/lib/asset-review-report";
import { createCanvas } from "@napi-rs/canvas";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAsset, addAssetImage, approveAsset, readAsset } from "../server/asset-store.mjs";
import { inspectTransferredAsset, previewAssetTransfer, transferAssetToUnity } from "../server/asset-unity.mjs";
import { acquireWorkspaceLease } from "../server/workspace-lease.mjs";

let temp: string, unity: string, approved: any;
beforeEach(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-asset-unity-")); vi.stubEnv("VE_DATA_ROOT", temp);
  const data = path.join(temp, "workspace/projects/test"); fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(path.join(data, "project.json"), "{}");
  unity = path.join(temp, "Unity"); fs.mkdirSync(path.join(unity, "Assets"), { recursive: true }); fs.mkdirSync(path.join(unity, "ProjectSettings"));
  fs.writeFileSync(path.join(unity, "ProjectSettings/ProjectVersion.txt"), "m_EditorVersion: 6000.3.10f1\n");
  const canvas = createCanvas(16, 16); canvas.getContext("2d").fillRect(0, 0, 16, 16);
  let record = createAsset("test", { title: "검사", kind: "ui", purpose: "검사", brief: "검사", width: 16, height: 16, format: "png", alpha: "opaque", palette: [], commercial: false });
  record = (await addAssetImage("test", record.id, record.revision, { kind: "candidate", consent: true, name: "test.png", base64: canvas.toBuffer("image/png").toString("base64"), provenance: { tool: "fixture", licenseStatus: "unknown" } })).record;
  approved = await approveAsset("test", record.id, record.revision, { candidateId: record.candidates[0].id, confirmed: true, styleReviewed: true, acknowledgeLicense: true, notes: "테스트" });
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });
const preview = () => previewAssetTransfer("test", approved.id, approved.revision, unity);
const transfer = (value = preview(), extra = {}) => transferAssetToUnity("test", approved.id, approved.revision, { workdir: unity, previewHash: value.previewHash, confirmed: true, ...extra });

it("미리보기는 쓰지 않고 승인 원본·출처만 새 폴더에 복사하며 재요청은 재사용한다", () => {
  const p = preview(); expect(fs.readdirSync(path.join(unity, "Assets"))).toEqual([]);
  const result = transfer(p); expect(result.record.transfers?.[0]).toMatchObject({ status: "files_copied", unityVerified: false });
  const copy = result.record.transfers![0];
  expect(copy.candidateId).toBe(approved.approval.candidateId);
  const report = assetReviewReport(readAsset("test", approved.id));
  expect(report.split("## Unity로 복사한 승인 파일")[1]).toContain("시안 1 · test.png");
  for (const value of [p.imagePath, copy.sha256, "파일 복사"]) expect(report).toContain(value);
  expect(report).not.toContain(unity);
  expect(assetReviewReport({ ...result.record, transfers: [{ ...copy, candidateId: undefined }] })).toContain("전송 당시 시안 ID 미기록");
  expect(fs.readFileSync(path.join(unity, p.imagePath)).toString("base64")).toBe(approved.candidates[0].base64);
  const receipt = JSON.parse(fs.readFileSync(path.join(unity, p.destination, "vision-engine-asset.json"), "utf8")); expect(receipt.provenance.licenseStatus).toBe("unknown");
  approved = result.record; const p2 = preview(); expect(p2.existing).toBe(true);
  expect(transfer(p2).record.revision).toBe(approved.revision); expect(readAsset("test", approved.id).transfers).toHaveLength(1);
});
it("다른 대상에 전송한 뒤 이전 대상으로 돌아오면 최근 기록을 갱신하고 연속 재요청은 한 번만 기록한다", () => {
  const first = unity, second = path.join(temp, "Unity2");
  fs.cpSync(first, second, { recursive: true });
  for (const destination of [first, second, first, first]) {
    unity = destination;
    approved = transfer().record;
  }
  expect(approved.transfers.map((entry: { workdir: string }) => entry.workdir)).toEqual([first, second, first]);
});
it("Coplay 패키지 선언을 안내하면서 연결 상태와 파일 전송은 별도로 처리한다", () => {
  expect(preview().coplayDeclaration).toBe("unknown");
  const packages = path.join(unity, "Packages");
  fs.mkdirSync(packages);
  const manifest = path.join(packages, "manifest.json");
  fs.writeFileSync(manifest, JSON.stringify({ dependencies: {} }));
  const before = preview();
  expect(before.coplayDeclaration).toBe("unlisted");
  fs.writeFileSync(manifest, JSON.stringify({ dependencies: { "com.coplaydev.unity-mcp": "file:local-package" } }));
  expect(preview().coplayDeclaration).toBe("declared");
  fs.writeFileSync(manifest, "invalid");
  expect(preview().coplayDeclaration).toBe("unknown");
  expect(transfer(before).record.transfers).toHaveLength(1);
});

it("동의·승인 버전·미리보기 불일치·Unity 버전 변경은 쓰기 전에 차단한다", () => {
  const p = preview(); expect(() => transfer(p, { confirmed: false })).toThrow(/동의/);
  expect(() => transfer(p, { previewHash: "stale" })).toThrow(/다시/);
  fs.writeFileSync(path.join(unity, "ProjectSettings/ProjectVersion.txt"), "m_EditorVersion: 6000.3.11f1\n");
  expect(() => transfer(p)).toThrow(/다시/); expect(fs.readdirSync(path.join(unity, "Assets"))).toEqual([]);
  expect(() => previewAssetTransfer("test", approved.id, 1, unity)).toThrow(/승인/);
});
it("기존 파일 변경·알 수 없는 파일·기존 메타 파일을 덮어쓰지 않는다", () => {
  const p = preview(); approved = transfer(p).record;
  fs.writeFileSync(path.join(unity, p.imagePath), "user change"); expect(() => preview()).toThrow(/덮어/);
  expect(fs.readFileSync(path.join(unity, p.imagePath), "utf8")).toBe("user change");
});
it("대상 프로젝트 쓰기 잠금이 있으면 가져오지 않는다", () => {
  const p = preview(), lease = acquireWorkspaceLease(unity, { action: "goal" });
  try { expect(() => transfer(p)).toThrow(/잠금/); } finally { lease.release(); }
  expect(fs.readdirSync(path.join(unity, "Assets"))).toEqual([]);
});
it("Assets가 외부 연결이면 미리보기부터 거부한다", () => {
  const outside = path.join(temp, "outside"); fs.mkdirSync(outside); fs.rmdirSync(path.join(unity, "Assets"));
  fs.symlinkSync(outside, path.join(unity, "Assets"), "junction");
  expect(() => preview()).toThrow(/연결/); expect(fs.readdirSync(outside)).toEqual([]);
});
it("파일 보존 후 기록 실패는 재미리보기로 복구하고 원본을 다시 쓰지 않는다", () => {
  const p = preview(), lease = acquireWorkspaceLease(path.join(temp, "workspace/projects/test"), { action: "other" });
  try { expect(() => transfer(p)).toThrow(/잠금/); } finally { lease.release(); }
  expect(fs.existsSync(path.join(unity, p.imagePath))).toBe(true); expect(preview().existing).toBe(true);
  expect(transfer().record.transfers).toHaveLength(1);
});
it("남은 Unity 메타 파일과 불완전한 폴더는 자동 복구·덮어쓰기하지 않는다", () => {
  const p = preview(); fs.mkdirSync(path.dirname(path.join(unity, p.destination)), { recursive: true });
  fs.writeFileSync(path.join(unity, `${p.destination}.meta`), "guid: test"); expect(() => preview()).toThrow(/메타/);
});

it("파일 대조 실패에서 해당 경로를 알려 주고 변경된 파일과 전송 기록을 보존한다", () => {
  const target = preview();
  approved = transfer(target).record;
  const inspect = () => inspectTransferredAsset("test", approved.id, approved.revision, unity);
  const image = path.join(unity, target.imagePath);
  expect(inspect).toThrow(/이미지의 .meta 파일이 없습니다/);
  const guid = "123456789abcdef0123456789abcdef0";
  for (const invalid of ["guid: " + "0".repeat(32), "guid: " + guid + "\nguid: " + guid]) {
    fs.writeFileSync(image + ".meta", invalid);
    expect(inspect).toThrow(/유효한 Unity GUID/);
  }
  fs.writeFileSync(image + ".meta", "guid: " + guid);
  expect(inspect().guid).toBe(guid);
  for (const name of ["image.png", "vision-engine-asset.json"]) {
    const file = path.join(unity, target.destination, name);
    const original = fs.readFileSync(file);
    fs.writeFileSync(file, "아티스트 수정");
    expect(inspect).toThrow(target.destination + "/" + name);
    expect(fs.readFileSync(file, "utf8")).toBe("아티스트 수정");
    fs.unlinkSync(file);
    expect(inspect).toThrow("전송 파일이 없습니다");
    expect(fs.existsSync(file)).toBe(false);
    fs.writeFileSync(file, original);
  }
  expect(readAsset("test", approved.id).revision).toBe(approved.revision);
});
