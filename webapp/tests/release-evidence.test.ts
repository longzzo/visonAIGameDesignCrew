import { inspectOfficeModel } from "../shared/office-model-evidence.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commercialGateSummary, validateUpdateManifest } from "../../scripts/generate-release-evidence.mjs";

const completeProduct = {
  vendor: "Vision Engine Test",
  legalName: "Vision Engine Test LLC",
  sellerCountry: "KR",
  supportEmail: "support@example.test",
  websiteUrl: "https://example.test",
  privacyUrl: "https://example.test/privacy",
  termsUrl: "https://example.test/terms",
  refundPolicyUrl: "https://example.test/refund",
  supportPolicyUrl: "https://example.test/support",
  updateUrl: "https://example.test/releases/",
  supportResponseHours: 48,
  updatesEnabled: true,
};

const installerSha256 = "a".repeat(64);
const officeSource = { file: "memorial.glb", sha256: "d".repeat(64), provider: "Meshy", taskId: "test-task",
  commercialUse: "confirmed", rightsEvidence: "시험 자료 · 생성 계정 사용권 검토 기록" };
const officeRecord = inspectOfficeModel(officeSource, officeSource.sha256);
const appSha256 = "e".repeat(64);
const passingE2e = {
  scope: "full", runningAppSha256: appSha256,
  installerSha256,
  desktop: true,
  desktopShortcut: "C:/Desktop/Vision Engine.lnk",
  observedSplashTitle: "Vision Engine 준비 중",
  observedWindowTitle: "Vision Engine 스튜디오",
  ok: true,
  securityHeaders: true,
  hostileHostBlocked: true,
  hostileOriginBlocked: true,
  singleInstance: true,
  backupRoundTrip: true,
  projectPdf: { beforeBackup: appSha256, afterImport: appSha256, afterRecovery: appSha256, restoredAfterRecovery: appSha256 },
  runtimeAutoRecovery: true,
  runtimeProcesses: { app: 100, before: 200, after: 300 },
  uninstallVerified: true,
  removalState: { executableRemoved: true, shortcutRemoved: true, projectFilePreserved: true, projectSha256Before: "e".repeat(64), projectSha256After: "e".repeat(64), uninstallRegistrationRemoved: true },
  deckFormats: ["html", "pdf", "pptx"],
  steamReleaseAvailable: true,
  downloadedWindowsWorker: { standalone: true, sha256: "b".repeat(64), shippedSha256: "b".repeat(64), unity: "6000.3.10f1", sourceSha256: "c".repeat(64) },
};

describe("상용 릴리스 증거", () => {
  it("배포 설정 원문이 없거나 HTTPS 주소와 패키지 채널이 맞지 않으면 통과하지 않는다", async () => {
    const { evaluateDistributionSettings, distributionSettings } = await import("../shared/distribution-settings.mjs");
    const snapshot = distributionSettings(completeProduct, completeProduct.updateUrl);
    expect(evaluateDistributionSettings(snapshot)).toMatchObject({ metadataComplete: true, updateChannelEnabled: true });
    expect(evaluateDistributionSettings(undefined)).toMatchObject({ metadataComplete: false, updateChannelEnabled: false });
    expect(evaluateDistributionSettings({ ...snapshot, publishUrl: [completeProduct.updateUrl] }).updateChannelEnabled).toBe(false);
    expect(evaluateDistributionSettings({ ...snapshot, websiteUrl: "https://" }).invalidMetadata).toContain("websiteUrl");
  });
  it("서명·업데이트·메타데이터가 모두 증명돼야 고객 배포 가능으로 판정한다", () => {
    const ready = commercialGateSummary({
      product: completeProduct,
      verification: { ok: true, officeMemorial: officeRecord, sha256: installerSha256, appSha256, signature: "Valid", appSignature: "Valid" },
      e2e: passingE2e,
    });
    expect(ready.customerDistributionReady).toBe(true);
    expect(ready.blockers).toEqual([]);

    const blocked = commercialGateSummary({
      product: { ...completeProduct, legalName: "", updatesEnabled: false },
      verification: { ok: true, officeMemorial: officeRecord, sha256: installerSha256, appSha256, signature: "NotSigned", appSignature: "NotSigned" },
      e2e: passingE2e,
    });
    expect(blocked.customerDistributionReady).toBe(false);
    expect(blocked.missingMetadata).toContain("legalName");
    expect(blocked.blockers).toEqual(expect.arrayContaining([
      "Windows Authenticode 서명 미완료",
      "공개 자동 업데이트 채널 미활성",
    ]));

    const malformed = commercialGateSummary({
      product: { ...completeProduct, supportEmail: "invalid", sellerCountry: "KOR" },
      verification: { ok: true, officeMemorial: officeRecord, sha256: installerSha256, appSha256, signature: "Valid", appSignature: "Valid" },
      e2e: passingE2e,
      publishUrl: completeProduct.updateUrl,
    });
    expect(malformed.invalidMetadata).toEqual(expect.arrayContaining(["supportEmail", "sellerCountry"]));
    expect(malformed.customerDistributionReady).toBe(false);

    const missingE2e = commercialGateSummary({
      product: completeProduct,
      verification: { ok: true, officeMemorial: officeRecord, sha256: installerSha256, appSha256, signature: "Valid", appSignature: "Valid" },
      e2e: { ok: false, missing: true },
    });
    expect(missingE2e.windowsE2E).toBe(false);
    expect(missingE2e.blockers).toContain("Windows 전체 E2E 미통과");
  });

  it.each([{ provider: "" }, { taskId: " " }, { rightsEvidence: null }, { sha256: "e".repeat(64) }, { commercialUse: "unverified" }])(
    "모델 출처의 필수 근거가 누락되거나 파일이 다르면 배포를 보류한다 %o", fields => {
      const memorial = inspectOfficeModel({ ...officeSource, ...fields }, officeSource.sha256);
      expect(memorial.commercialUseConfirmed).toBe(false);
      const gates = commercialGateSummary({ product: completeProduct, e2e: passingE2e,
        verification: { ok: true, sha256: installerSha256, appSha256, signature: "Valid", appSignature: "Valid", officeMemorial: memorial } });
      expect(gates.customerDistributionReady).toBe(false);
    });
  it("확인 표시만 남은 과거 보고서에서 사용권을 추정하지 않는다", () => {
    const gates = commercialGateSummary({ product: completeProduct, e2e: passingE2e,
      verification: { officeMemorial: { ...officeRecord, rightsEvidence: undefined } } });
    expect(gates.officeArtVerified).toBe(false);
  });

  it("묶음 3D 모델의 권리가 미확인이면 패키지가 유효해도 고객 배포를 보류한다", () => {
    const result = commercialGateSummary({ product: completeProduct, e2e: passingE2e,
      verification: { ok: true, sha256: installerSha256, appSha256, signature: "Valid", appSignature: "Valid",
        officeMemorial: { fileMatches: true, commercialUseConfirmed: false } } });
    expect(result.officeArtVerified).toBe(false);
    expect(result.customerDistributionReady).toBe(false);
  });
  it.each([
    { installerSha256: "b".repeat(64) },
    { installerSha256: undefined },
    { runningAppSha256: undefined },
    { runningAppSha256: "f".repeat(64) },
    { scope: "desktop-only" },
    { observedSplashTitle: undefined },
    { observedWindowTitle: "Vision Engine 준비 중" },
    { desktopShortcut: "Vision Engine.exe" },
    { desktop: false },
    { runtimeProcesses: undefined },
    { projectPdf: undefined },
    { projectPdf: { ...passingE2e.projectPdf, afterImport: "0".repeat(64) } },
    { projectPdf: { ...passingE2e.projectPdf, restoredAfterRecovery: "" } },
    { runtimeProcesses: { app: 100, before: 200, after: 200 } },
    { runtimeProcesses: { app: 100, before: 100, after: 300 } },
    { runtimeProcesses: { app: 100, before: 200, after: "300" } },
    { runtimeProcesses: { app: 100, before: 0, after: 300 } },
    { runtimeProcesses: { app: 100, before: 200, after: 2 ** 32 } },
    { steamReleaseAvailable: undefined },
    { downloadedWindowsWorker: undefined },
    { downloadedWindowsWorker: { ...passingE2e.downloadedWindowsWorker, shippedSha256: "f".repeat(64) } },
    { downloadedWindowsWorker: { ...passingE2e.downloadedWindowsWorker, standalone: false } },
    { downloadedWindowsWorker: { ...passingE2e.downloadedWindowsWorker, sourceSha256: "" } },
    { deckFormats: "html pdf pptx" },
    { missing: true },
    { uninstallVerified: 1 },
    { removalState: undefined },
    { removalState: { ...passingE2e.removalState, projectSha256Before: undefined, projectSha256After: undefined } },
    { removalState: { ...passingE2e.removalState, projectSha256After: "f".repeat(64) } },
    { removalState: { ...passingE2e.removalState, projectSha256Before: "x", projectSha256After: "x" } },
    { removalState: { ...passingE2e.removalState, shortcutRemoved: false } },
    { removalState: { ...passingE2e.removalState, projectFilePreserved: false } },
    { removalState: { ...passingE2e.removalState, uninstallRegistrationRemoved: false } },
  ])("설치본과 창 관측 근거가 부족하면 E2E 통과를 보류한다 %o", (fields) => {
    const gates = commercialGateSummary({
      product: completeProduct,
      verification: { ok: true, officeMemorial: officeRecord, sha256: installerSha256, appSha256, signature: "Valid", appSignature: "Valid" },
      e2e: { ...passingE2e, ...fields },
    });
    expect(gates.windowsE2E).toBe(false);
    expect(gates.customerDistributionReady).toBe(false);
  });

  it("latest.yml의 버전·파일명·크기·SHA-512를 실제 설치 파일과 대조한다", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-engine-release-evidence-test-"));
    const installerName = "VisionEngine-Setup-9.9.9.exe";
    const installer = path.join(dir, installerName);
    try {
      fs.writeFileSync(installer, "test-installer-content", "utf-8");
      const sha512 = crypto.createHash("sha512").update(fs.readFileSync(installer)).digest("base64");
      const manifest = `version: 9.9.9\nfiles:\n  - url: ${installerName}\n    sha512: ${sha512}\n    size: ${fs.statSync(installer).size}\npath: ${installerName}\nsha512: ${sha512}\n`;
      expect(() => validateUpdateManifest(manifest, { version: "9.9.9", installerName, installerFile: installer })).not.toThrow();
      expect(() => validateUpdateManifest(manifest.replace("version: 9.9.9", "version: 9.9.8"), {
        version: "9.9.9", installerName, installerFile: installer,
      })).toThrow(/버전 불일치/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
