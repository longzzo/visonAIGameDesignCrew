import { preGeneratedEvidenceNote, buildAssetOrigin, buildOriginSummary, restrictedAssetSources, unconfirmedLicenseSources } from "../shared/steam-release";
import { describe, expect, it } from "vitest";
import { INITIAL_STEAM_SCOPE, type SteamAssets, type SteamCandidate, type SteamPlaytest } from "../shared/steam-release";
import { checklistKey, kstInstant, reviewKey, steamCandidateView, STEAM_RULES } from "../server/steam-release-rules";
import { reconcileSteamAssets } from "../server/steam-release-assets";
import { BATTLE_BALANCE_ASSET } from "../shared/steam-design";
import type { AssetImage, AssetRecord } from "../server/asset-store.mjs";

const build = {
  jobId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", buildGuid: "b".repeat(32), sourceSha256: "c".repeat(64), playerDataSha256: "d".repeat(64),
  createdAt: 1, bundle: { bytes: 1234, sha256: "e".repeat(64), fileCount: 4 },
};
const direct: SteamPlaytest = { sessionId: "1".repeat(32), capture: "player", durationMs: 600_000, truncated: false };
const automated: SteamPlaytest = { sessionId: "2".repeat(32), capture: "automated", durationMs: 27_266, truncated: false };
const inventory = { sha256: "a".repeat(64), assets: [{ path: "Assets/Effects/Warn.png", guid: "b".repeat(32), sha256: "2".repeat(64) }] };
const verifiedAssets: SteamAssets = { state: "available", sourceSha256: inventory.sha256, rows: [] };
function ledger() {
  const image = (digit: string, origin: NonNullable<AssetImage["origin"]>, retouch?: AssetImage["retouch"]) => ({
    id: "image-" + digit.repeat(64), name: digit + ".png", origin, retouch, raster: { sha256: digit.repeat(64) },
    provenance: { licenseStatus: "user_confirmed", licenseNotes: "권리 확인 시험" },
  } as AssetImage);
  const original = image("1", "ai_generated");
  const revised = image("2", "mixed", { parentId: original.id, artist: "시험 아티스트", notes: "전투 예고 수정" });
  return { id: "asset-12345678-1234-1234-1234-123456789012", spec: { title: "시험 경고", commercial: true }, status: "approved", candidates: [original, revised],
    approval: { candidateId: revised.id, licenseStatus: "user_confirmed", at: 1 } } as AssetRecord;
}
function candidate(): SteamCandidate {
  return {
    schema: 1, id: build.jobId, revision: 0, createdAt: 1, verifiedAt: 1, build, scope: {
      ...INITIAL_STEAM_SCOPE, appId: "100001", regions: "DE,KR", account: "initial", feePaidAt: "2026-12-01T10:45",
      comingSoonAt: "2026-12-10T18:30", plannedAt: "2026-12-24T18:30", preGenerated: "yes", liveGenerated: "no",
    },
    decisions: [], approvals: [],
  };
}
function reviewed(item: SteamCandidate, assets = verifiedAssets) {
  item.decisions = STEAM_RULES.map(rule => ({
    rule: rule.id, scopeKey: reviewKey(rule, item, assets), at: 10, verdict: "pass", reviewer: "시험용 검토자",
    reference: "테스트에서만 사용하는 메모", playtestId: rule.id === "qa" ? direct.sessionId : undefined,
  }));
  return item;
}

describe("Steam 출시 후보 검토", () => {
  it("사용자가 입력한 KST 시간으로 두 대기기간 중 늦은 시점을 사용한다", () => {
    const item = candidate();
    expect(kstInstant("2026-02-31T10:00")).toBeNull();
    expect(steamCandidateView(item, [], true).minimumReleaseAt).toBe(kstInstant("2026-12-24T18:30"));
    item.scope.plannedAt = "2026-12-20T10:00";
    const view = steamCandidateView(item, [], true);
    expect(view.checks.find(check => check.id === "account")?.state).toBe("blocked");
    expect(view.checks.find(check => check.id === "coming-soon")?.state).toBe("blocked");
  });

  it("공개 범위와 AI 사용 상태를 기준으로 관련된 확인을 표시한다", () => {
    const item = candidate();
    item.scope.regions = "KR";
    item.scope.liveGenerated = "yes";
    const view = steamCandidateView(item, [], true);
    expect(view.checks.find(check => check.id === "live-ai")?.state).toBe("pending");
    expect(view.checks.find(check => check.id === "germany-rating")?.state).toBe("na");
    item.scope.regions = "GLOBAL";
    item.scope.preGenerated = "unknown";
    const global = steamCandidateView(item, [], true);
    expect(global.checks.find(check => check.id === "germany-rating")?.state).toBe("pending");
    expect(global.checks.find(check => check.id === "content-survey")?.state).toBe("blocked");
  });

  it("직접 플레이가 연결된 빌드에서만 QA와 내부 승인을 유지한다", () => {
    const item = reviewed(candidate());
    const checked = steamCandidateView(item, [direct, automated], true, STEAM_RULES, verifiedAssets);
    expect(checked.readyForApproval).toBe(true);
    item.approvals = [{ reviewer: "시험용 책임자", note: "승인 흐름 시험", at: 12, revision: item.revision, checklistKey: checklistKey(checked.checks) }];
    expect(steamCandidateView(item, [direct, automated], true, STEAM_RULES, verifiedAssets).localApprovalCurrent).toBe(true);
    const missing = steamCandidateView(item, [automated], true, STEAM_RULES, verifiedAssets);
    expect(missing.checks.find(check => check.id === "qa")?.state).toBe("review");
    expect(missing.localApprovalCurrent).toBe(false);
    expect(steamCandidateView(item, [direct], false).localApprovalCurrent).toBe(false);
  });

  it("새 전투 밸런스 수록 후보는 팀 설계 확인을 받아야 내부 승인이 유효하다", () => {
    const item = candidate();
    item.build = { ...item.build, inventory: { ...inventory, assets: [{ ...inventory.assets[0], path: BATTLE_BALANCE_ASSET }] } };
    reviewed(item);
    expect(steamCandidateView(item, [direct], true, STEAM_RULES, verifiedAssets).readyForApproval).toBe(false);
    const test = steamCandidateView(item, [direct], true, STEAM_RULES, verifiedAssets, { state: "test", canReview: true });
    expect(test.readyForApproval).toBe(false);
    const approved = { state: "current" as const, canReview: true };
    const current = steamCandidateView(item, [direct], true, STEAM_RULES, verifiedAssets, approved);
    expect(current.readyForApproval).toBe(true);
    item.approvals.push({ reviewer: "시험 책임자", note: "설계 연결 시험", at: 12, revision: item.revision, checklistKey: checklistKey(current.checks) });
    expect(steamCandidateView(item, [direct], true, STEAM_RULES, verifiedAssets, approved).localApprovalCurrent).toBe(true);
    const needsReview = steamCandidateView(item, [direct], true, STEAM_RULES, verifiedAssets, { state: "changed", canReview: true });
    expect(needsReview.localApprovalCurrent).toBe(false);
    expect(needsReview.approvals).toHaveLength(1);
  });

  it("공식 규정 개정은 영향을 받는 검토를 다시 열고 이전 기록을 보존한다", () => {
    const item = reviewed(candidate());
    const before = steamCandidateView(item, [direct], true, STEAM_RULES, verifiedAssets);
    item.approvals = [{ reviewer: "시험 책임자", note: "승인 스냅샷", at: 12, revision: item.revision, checklistKey: checklistKey(before.checks) }];
    const changedRules = STEAM_RULES.map(rule => rule.id === "content-survey" ? { ...rule, version: "next" } : rule);
    const result = steamCandidateView(item, [direct], true, changedRules, verifiedAssets);
    expect(result.checks.filter(check => check.state === "review").map(check => check.id)).toEqual(["content-survey"]);
    expect(result.checks.find(check => check.id === "content-survey")?.decision?.reviewer).toBe("시험용 검토자");
    expect(result.localApprovalCurrent).toBe(false);
    expect(result.approvals).toEqual(item.approvals);
  });

  it("수록 OBJ는 이미지 승인과 별도로 파일 지문·최신 메시 검토·복원 경계를 확인한다", () => {
    const record = ledger();
    const image = record.candidates[1];
    const hash = "3".repeat(64);
    record.editableSources = [{ candidateId: image.id, name: "Grip.obj", sha256: hash, bytes: 100, addedAt: 1 } as NonNullable<AssetRecord["editableSources"]>[number]];
    const approve = { action: "mesh_review", candidateId: image.id, decision: "approved", meshHash: hash, at: 10 } as const;
    const row = { ...inventory.assets[0], path: `Assets/VisionEngineGenerated/${record.id}-${image.raster.sha256.slice(0,12)}-mesh-${hash.slice(0,12)}-10/model.obj`, sha256: hash };
    const reconcile = () => reconcileSteamAssets({ ...inventory, assets: [row] }, () => [record]);
    record.history = [approve];
    expect(reconcile().rows[0].status).toBe("rights_pending");
    expect(buildAssetOrigin(reconcile().rows[0])).toEqual({ aiRecorded: false, needsSource: true });
    record.history[0] = { ...approve, meshProvenance: { origin: "human_made", license: "user_confirmed", notes: "테스트 근거" } };
    expect(buildAssetOrigin(reconcile().rows[0])).toEqual({ aiRecorded: false, needsSource: false });
    expect(reconcile().rows[0]).toMatchObject({ status: "approved", ledger: { mesh: { name: "Grip.obj", reviewAt: 10 } } });
    record.history.push({ ...approve, at: 11, decision: "rejected" });
    expect(reconcile().rows[0].ledger?.mesh?.reviewIssue).toContain("반려됐습니다");
    expect(reconcile().rows[0].status).toBe("mesh_review_pending");
    expect(steamCandidateView(candidate(), [], true, STEAM_RULES, reconcile()).checks.find(c => c.id === "rights")?.state).toBe("blocked");
    record.history.push({ at: 12, action: "restored_requires_review" });
    expect(reconcile().rows[0].ledger?.mesh?.reviewIssue).toContain("현재 승인 기록이 없습니다");
    expect(reconcile().rows[0].ledger?.mesh?.reviewAt).toBeUndefined();
    record.history.push({ ...approve, at: 13 });
    expect(reconcile().rows[0].ledger?.mesh?.reviewIssue).toContain("최신 승인과 다릅니다");
    expect(reconcile().rows[0].status).toBe("mesh_review_pending");
    row.sha256 = "9".repeat(64);
    expect(reconcile().rows[0].status).toBe("managed_missing");
  });

  it("실제 수록 지문에서 원본과 사람의 리터치를 찾아 대장의 상업 권리와 함께 연결한다", () => {
    const record = ledger();
    const assets = reconcileSteamAssets(inventory, () => [record]);
    expect(assets.rows[0].status).toBe("approved");
    expect(assets.rows[0].ledger?.lineage.map(version => version.origin)).toEqual(["ai_generated", "mixed"]);
    expect(assets.rows[0].ledger?.lineage.map(version => version.sha256)).toEqual(["1".repeat(64), "2".repeat(64)]);
    const pair = [record, { ...record, id: record.id + "-other" }];
    const ambiguous = reconcileSteamAssets(inventory, () => pair).rows[0];
    expect(ambiguous.status).toBe("ambiguous");
    expect(ambiguous.ledger).toBeUndefined();
    expect(ambiguous.matches?.map(m => [m.id, m.imageId, m.version, m.mesh]))
      .toEqual(pair.map(r => [r.id, r.candidates[1].id, 2, false]));
    expect(reconcileSteamAssets(inventory, () => [...pair].reverse()).rows[0]).toEqual(ambiguous);
    const managed = { ...inventory, assets: [{ ...inventory.assets[0], path: `Assets/VisionEngineGenerated/${record.id}-${"2".repeat(12)}/image.png` }] };
    expect(reconcileSteamAssets(managed, () => [record, { ...record, id: record.id + "-other" }]).rows[0].status).toBe("approved");
    expect(reconcileSteamAssets(managed, () => [{ ...record, id: record.id + "-other" }]).rows[0].status).toBe("managed_missing");
    expect(reconcileSteamAssets(inventory, () => [{ ...record, spec: { ...record.spec, commercial: false } }]).rows[0].status).toBe("rights_pending");
  });

  it("수록 리터치가 사용 확인됐어도 제한된 원본을 출시 담당자에게 표시한다", () => {
    const record = ledger();
    record.candidates[0].provenance.licenseStatus = "restricted";
    const assets = reconcileSteamAssets(inventory, () => [record]);
    expect(assets.rows[0].status).toBe("rights_pending");
    expect(restrictedAssetSources(assets.rows[0])).toEqual(["원본 · 1.png"]);
    expect(steamCandidateView(reviewed(candidate(), assets), [direct], true, STEAM_RULES, assets).readyForApproval).toBe(false);
    record.candidates[0].provenance.licenseStatus = "unknown";
    expect(restrictedAssetSources(reconcileSteamAssets(inventory, () => [record]).rows[0])).toEqual([]);
  });

  it("수록본과 승인 당시의 미확인·제한 사용권을 각각 찾는다", () => {
    const record = ledger();
    record.approval!.licenseStatus = "restricted";
    record.candidates[0].provenance.licenseStatus = "unknown";
    const row = () => reconcileSteamAssets(inventory, () => [record]).rows[0];
    expect(row().status).toBe("rights_pending");
    expect(restrictedAssetSources(row())).toEqual(["승인 당시 사용권"]);
    expect(unconfirmedLicenseSources(row())).toEqual(["원본 · 1.png"]);
    record.approval!.licenseStatus = "legacy";
    expect(unconfirmedLicenseSources(row())).toEqual(["원본 · 1.png", "승인 당시 사용권"]);
    expect(restrictedAssetSources(row())).toEqual([]);
  });

  it("예전 원본에 사용 확인만 있고 근거가 비어 있으면 출시 권리 검토를 보류한다", () => {
    const record = ledger();
    record.candidates[0].provenance.licenseNotes = "  ";
    const assets = reconcileSteamAssets(inventory, () => [record]);
    expect(assets.rows[0].status).toBe("rights_pending");
    expect(assets.rows[0].ledger?.lineage[0].license).toBe("user_confirmed");
    expect(steamCandidateView(reviewed(candidate(), assets), [direct], true, STEAM_RULES, assets).readyForApproval).toBe(false);
  });

  it.each(["원본 누락", "순환 참조"])("제작 경로에 %s가 있으면 출처 확인과 출시 승인을 보류한다", scenario => {
    const record = ledger();
    const revised = record.candidates[1];
    revised.retouch!.parentId = scenario === "원본 누락" ? "missing" : revised.id;
    const assets = reconcileSteamAssets(inventory, () => [record]);
    expect(assets.rows[0].status).toBe("lineage_incomplete");
    expect(assets.rows[0].ledger?.lineage).toHaveLength(1);
    expect(buildAssetOrigin(assets.rows[0])).toEqual({ aiRecorded: true, needsSource: true });
    expect(steamCandidateView(reviewed(candidate(), assets), [direct], true, STEAM_RULES, assets).readyForApproval).toBe(false);
  });
  it("대장에서 다른 버전을 채택하면 같은 ZIP의 권리와 설문 확인을 다시 연다", () => {
    const record = ledger();
    const assets = reconcileSteamAssets(inventory, () => [record]);
    const item = reviewed(candidate(), assets);
    const checked = steamCandidateView(item, [direct], true, STEAM_RULES, assets);
    expect(checked.readyForApproval).toBe(true);
    item.approvals = [{ reviewer: "시험 승인자", note: "승인 은닉 방지 시험", at: 11, revision: item.revision, checklistKey: checklistKey(checked.checks) }];
    expect(steamCandidateView(item, [direct], true, STEAM_RULES, assets).localApprovalCurrent).toBe(true);
    const restricted = reconcileSteamAssets(inventory, () => [{ ...record, approval: { ...record.approval!, licenseStatus: "restricted" } }]);
    const hold = steamCandidateView(item, [direct], true, STEAM_RULES, restricted);
    expect(hold.localApprovalCurrent).toBe(false);
    expect(hold.checks.find(check => check.id === "rights")?.state).toBe("blocked");
    expect(hold.checks.find(check => check.id === "content-survey")?.state).toBe("review");
    expect(hold.checks.find(check => check.id === "qa")?.state).toBe("pass");
    expect(hold.approvals).toEqual(item.approvals);
    const changed = reconcileSteamAssets(inventory, () => [{ ...record, approval: { ...record.approval!, candidateId: record.candidates[0].id } }]);
    const view = steamCandidateView(item, [direct], true, STEAM_RULES, changed);
    expect(view.assets.rows[0].status).toBe("superseded");
    expect(view.assets.rows[0].ledger?.replacementImage).toEqual({ version: 1, id: record.candidates[0].id, name: "1.png", sha256: "1".repeat(64) });
    expect(view.assets.rows[0].ledger?.lineage.at(-1)?.sha256).toBe("2".repeat(64));
    expect(reconcileSteamAssets(inventory, () => [{ ...record, approval: null }]).rows[0].ledger?.replacementImage).toBeNull();
    expect(view.checks.find(check => check.id === "rights")?.state).toBe("blocked");
    expect(view.checks.find(check => check.id === "content-survey")?.state).toBe("review");
    expect(view.checks.find(check => check.id === "qa")?.state).toBe("pass");
    expect(view.localApprovalCurrent).toBe(false);
    expect(view.approvals).toHaveLength(1);
    expect(steamCandidateView(item, [direct], true).checks.find(check => check.id === "rights")?.state).toBe("blocked");
  });
});


it("수록 경로별로 AI 원본과 출처 미확인 단계를 독립적으로 집계한다", () => {
  const linked = reconcileSteamAssets(inventory, () => [ledger()]).rows[0];
  const partial = { ...linked, ledger: { ...linked.ledger!, lineage: linked.ledger!.lineage.map((version, i) =>
    i === 1 ? { ...version, origin: "unknown" as const } : version) } };
  const unlisted = { ...linked, status: "unlisted" as const, ledger: undefined };
  expect(buildAssetOrigin(linked)).toEqual({ aiRecorded: true, needsSource: false });
  expect(buildAssetOrigin(partial)).toEqual({ aiRecorded: true, needsSource: true });
  expect(buildAssetOrigin(unlisted)).toEqual({ aiRecorded: false, needsSource: true });
  expect(buildOriginSummary([linked, partial, unlisted])).toBe("수록 파일 기준 · AI 사용 기록 2개 · 제작 경위 확인 필요 2개");
});


it("미사용 선택과 AI 원본 기록을 대조하고 변경된 심사의 근거만 재검토한다", () => {
  const item = candidate();
  item.scope.preGenerated = "no";
  const record = ledger();
  const original = reconcileSteamAssets(inventory, () => [record]);
  const human = { ...original, rows: original.rows.map(row => ({ ...row, ledger: { ...row.ledger!,
    lineage: row.ledger!.lineage.map(version => ({ ...version, origin: "human_made" as const })) } })) };
  expect(preGeneratedEvidenceNote("no", human)).toBe("");
  expect(preGeneratedEvidenceNote("no", original)).toContain("수록 파일 1개");
  expect(preGeneratedEvidenceNote("yes", original)).toBe("");
  const survey = STEAM_RULES.find(rule => rule.id === "content-survey")!;
  item.decisions = [{ rule: survey.id, scopeKey: reviewKey(survey, item, human), at: 10, verdict: "pass", reviewer: "팀", reference: "기존 제작 기록" }];
  const view = steamCandidateView(item, [], true, STEAM_RULES, original);
  expect(view.checks.find(check => check.id === survey.id)?.state).toBe("review");
  expect(view.scope.preGenerated).toBe("no");
});
