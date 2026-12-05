import { addRetouchComment } from "../server/asset-store.mjs";
import { summarizeAsset } from "../server/asset-summary.mjs";
import { parseDataCsv } from "../shared/data-csv";
import { requestReviewLabel, alphaSummary, assetVersionCsv, assetReviewReport } from "../src/lib/asset-review-report";
import { assetLineage, recordedAiSource } from "../shared/asset-origin";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAsset, readAsset, listAssetSummaries, addAssetImage, copyGalleryAsset, approveAsset } from "../server/asset-store.mjs";
import { acquireWorkspaceLease, inspectWorkspaceLease, recoverWorkspaceLease } from "../server/workspace-lease.mjs";
import { createProjectBackup, restoreProjectBackup } from "../server/backup-store.mjs";

describe("에셋 명세·시안 검수·승인", () => {
  let temp: string;
  const project = "test";
  const directory = () => path.join(temp, "workspace/projects/test");
  const spec = (extra = {}) => ({ title: "체력 아이콘", kind: "icon", purpose: "HUD", brief: "민트색 원형 아이콘", width: 32, height: 32, format: "png", alpha: "transparent", palette: ["#6de0a5"], commercial: true, ...extra });
  const png = (opaque = false, blank = false, x = 8) => {
    const canvas = createCanvas(32, 32), context = canvas.getContext("2d"); context.fillStyle = "#6de0a5";
    if (!blank) context.fillRect(opaque ? 0 : x, opaque ? 0 : 8, opaque ? 32 : 16, opaque ? 32 : 16);
    return canvas.toBuffer("image/png").toString("base64");
  };
  const input = (extra = {}) => ({ kind: "candidate", consent: true, name: "test.png", base64: png(), provenance: { tool: "테스트 픽셀 생성", model: "", settings: "색상 #6de0a5", source: "테스트 전용", licenseStatus: "unknown", licenseNotes: "" }, ...extra });
  const approve = (record: any, extra = {}) => approveAsset(project, record.id, record.revision, { candidateId: record.candidates[0].id, confirmed: true, styleReviewed: true, acknowledgeLicense: true, notes: "참고와 대조함", ...extra });
  it("요청 항목을 빠뜨리거나 다른 시안·요청의 확인을 재사용하면 승인하지 않는다", async () => {
    let record = createAsset(project, spec({alpha:"any"}));
    record = (await addAssetImage(project,record.id,record.revision,input())).record;
    const sha = "a".repeat(64);
    record = (await addAssetImage(project,record.id,record.revision,input({action:"add-retouch",
      parentId:record.candidates[0].id, artist:"시험", notes:"수정",base64:png(true),
      request:{sha,brief:"색상\r\n  \n테두리"}}))).record;
    const candidateId = record.candidates[1].id;
    const requestReview = {sha,candidateId,items:[true,true]};
    const submit = (patch:object) => approve(record,{candidateId,author:"시험 검토자",requestReview,...patch});
    for (const patch of [{author:" "},{requestReview:undefined}, ...[{sha:"b"},{candidateId:"x"},{items:[true]},
      {items:[true,false]},{items:[true,"true"]}].map(p=>({requestReview:{...requestReview,...p}}))])
      await expect(submit(patch)).rejects.toThrow("수정 요청");
    const saved = await submit({});
    const child = saved.candidates[1], event = saved.history.at(-1)!;
    expect(event.requestReview).toEqual({sha,count:2});
    for (const report of [assetReviewReport(saved),assetVersionCsv(saved)]) {
      expect(report).toContain("검토자 확인 기록 · 2/2");
      expect(report).toContain(sha);
      expect(report).not.toContain("테두리");
    }
    for (const patch of [{candidateId:"other"},{author:""}, {requestReview:{sha,count:1}},
      {requestReview:{sha:"other",count:2}},{restored:true}])
      expect(requestReviewLabel(child,{...event,...patch})).toContain("불일치");
    const prior = {...event,requestReview:undefined};
    expect(requestReviewLabel(child,prior)).toContain("당시 항목 확인 기록 없음");
    expect(requestReviewLabel(child,{...prior,restored:true})).toContain("재확인 기록 없음");
    expect(requestReviewLabel({...child,artRequest:undefined},prior)).toBe("대조한 요청 없음");
  });
  it("종료된 동일 대장 작업만 복구하고 실행 중이거나 다른 작업의 잠금은 보존한다", async () => {
    const {execFileSync} = await import("node:child_process");
    const url = new URL("../server/workspace-lease.mjs",import.meta.url).href;
    const abandoned = (action:string) => execFileSync(process.execPath,["--input-type=module","-e",
      "import {acquireWorkspaceLease} from "+JSON.stringify(url)+"; acquireWorkspaceLease("+
      JSON.stringify(directory())+","+JSON.stringify({action,project})+")"],{windowsHide:true});
    const live = acquireWorkspaceLease(directory(),{action:"asset-record",project});
    try {expect(() => createAsset(project,spec())).toThrow(/잠금/);} finally {live.release();}
    abandoned("other");
    const token = inspectWorkspaceLease(directory())!.token;
    try {expect(() => createAsset(project,spec())).toThrow(/잠금/);}
    finally {recoverWorkspaceLease(directory(),token);}
    abandoned("asset-record");
    expect(createAsset(project,spec()).revision).toBe(1);
    expect(inspectWorkspaceLease(directory())).toBeNull();
  });
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-assets-")); vi.stubEnv("VE_DATA_ROOT", temp);
    fs.mkdirSync(directory(), { recursive: true }); fs.writeFileSync(path.join(directory(), "project.json"), '{"name":"아트 검증"}');
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });
  it("지난 승인 기록의 사용권 상태를 보고서에 보존한다", async () => {
    let record = createAsset(project, spec());
    record = (await addAssetImage(project, record.id, record.revision, input())).record;
    expect(assetReviewReport(record)).not.toContain("승인 당시 사용권");
    const approved = await approve(record);
    for (const [status, label] of [["restricted", "사용 제한"], ["user_confirmed", "사용자 확인"], ["unknown", "확인 필요"], ["", "확인 필요"], ["legacy", "확인 필요"]]) {
      const approval = { ...approved.approval!, licenseStatus: status };
      expect(assetReviewReport({ ...approved, approval })).toContain("승인 당시 사용권 · " + label);
    }
  });
  it("반투명 효과와 알파 0이 필요한 시안의 승인 조건을 따로 적용한다", async () => {
    const canvas = createCanvas(32, 32);
    const context = canvas.getContext("2d");
    context.globalAlpha = 0.5;
    context.fillRect(0, 0, 32, 32);
    const half = input({ base64: canvas.toBuffer("image/png").toString("base64") });
    let regular = createAsset(project, spec());
    regular = (await addAssetImage(project, regular.id, regular.revision, half)).record;
    expect((await approve(regular)).status).toBe("approved");
    let strict = createAsset(project, spec({ alpha: "clear_pixels" }));
    strict = (await addAssetImage(project, strict.id, strict.revision, half)).record;
    expect(strict.candidates[0].inspection?.passed).toBe(false);
    await expect(approve(strict)).rejects.toThrow("완전 투명 픽셀");
    context.clearRect(0, 0, 1, 1);
    strict = (await addAssetImage(project, strict.id, strict.revision, input({ base64: canvas.toBuffer("image/png").toString("base64") }))).record;
    expect(strict.candidates[1].inspection?.passed).toBe(true);
    await approve(strict, { candidateId: strict.candidates[1].id });
    const saved = readAsset(project, strict.id);
    const report = assetReviewReport(saved);
    expect(report).toContain("투명도 조건 · 완전 투명 픽셀 필요");
    expect(report).toContain("등록 당시 규격 검사 · 미통과\n규격 검사 오류 · 완전 투명 픽셀(알파 0)이 없습니다.");
    expect(report).toContain("등록 당시 규격 검사 · 통과");
    const [headings, failed, passed] = parseDataCsv(assetVersionCsv(saved));
    expect(failed[headings.indexOf("규격 검사 오류")]).toBe("완전 투명 픽셀(알파 0)이 없습니다.");
    expect(passed[headings.indexOf("등록 당시 규격 검사")]).toBe("통과");
    const historical = { ...saved, candidates: [{ ...saved.candidates[0], inspection: null }] };
    expect(assetReviewReport(historical)).toContain("등록 당시 규격 검사 · 기록 없음");
    expect(() => createAsset(project, spec({ alpha: "clear_pixels", format: "jpeg" }))).toThrow("JPEG");
  });

  it("반투명 가장자리를 완전 투명 픽셀과 구분해 보고한다", async () => {
    const canvas = createCanvas(32, 32);
    const context = canvas.getContext("2d");
    context.fillRect(0, 0, 1, 1);
    context.globalAlpha = 0.5;
    context.fillRect(1, 0, 2, 1);
    let record = createAsset(project, spec());
    record = (await addAssetImage(project, record.id, record.revision, input({ base64: canvas.toBuffer("image/png").toString("base64") }))).record;
    record = (await addAssetImage(project, record.id, record.revision, input({ base64: png(true) }))).record;
    const report = assetReviewReport(record);
    expect(report).toContain("완전 투명 1,021개 · 반투명 2개 · 불투명 1개");
    expect(report).toContain("전체 불투명 · 1,024픽셀");
    expect(alphaSummary({ ...record.candidates[0].raster, visiblePixels: undefined! })).toContain("미확인");
  });
  it("프로젝트를 복사 복원해도 예전 에셋 보고서 본문과 개정 연결을 보존한다", () => {
    const record = createAsset(project, spec());
    const markdown = assetReviewReport(record);
    const reports = path.join(directory(), "reports");
    fs.mkdirSync(reports);
    const report = { ts: 123, title: record.spec.title, agent: "art", markdown };
    fs.writeFileSync(path.join(reports, "123.json"), JSON.stringify(report));
    fs.writeFileSync(path.join(reports, "124.json"), JSON.stringify({ ...report, ts: 124, markdown: markdown.replace("프로젝트 test ·", "프로젝트 unrelated ·") }));
    const backup = createProjectBackup({ root: temp, projectId: project });
    const copy = restoreProjectBackup(backup.buffer, { root: temp }).imported[0].id;
    const restored = (id: string, ts: number) => JSON.parse(fs.readFileSync(path.join(temp, "workspace/projects", id, "reports", ts + ".json"), "utf8"));
    expect(restored(copy, 123)).toEqual({ ...report, assetReview: { id: record.id, revision: record.revision } });
    expect(restored(copy, 124).assetReview).toBeUndefined();
    expect(restored(project, 123)).toEqual(report);
    const second = restoreProjectBackup(createProjectBackup({ root: temp, projectId: copy }).buffer, { root: temp }).imported[0].id;
    expect(restored(second, 123)).toEqual(restored(copy, 123));
  });

  it("같은 파일명의 결정도 시안 번호로 구별하고 반려에 이전 승인 메모를 붙이지 않는다", async () => {
    vi.doMock("../src/store", () => ({ useVE: {} }));
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { AssetRetouchPanel } = await import("../src/components/AssetRetouchPanel");
    let record = createAsset(project, spec());
    record = (await addAssetImage(project, record.id, record.revision, input())).record;
    record = (await addAssetImage(project, record.id, record.revision, input({ base64: png(true) }))).record;
    record = await approve(record);
    const [first, second] = record.candidates;
    record.history.push({ at: record.updatedAt + 1, action: "approval_superseded", approval: record.approval! },
      { at: record.updatedAt + 2, action: "retouch_rejected", candidateId: first.id },
      { at: record.updatedAt + 3, action: "approved", candidateId: second.id, notes: "외곽선 확인" });
    const html = renderToStaticMarkup(createElement(AssetRetouchPanel, {
      project, record, busy: false, run: async fn => fn(), mutate: async () => {},
    }));
    expect(html).toContain("시안 1 · test.png · 반려 · 당시 이벤트에 미기록");
    expect(html).toContain("시안 2 · test.png · 채택 · 외곽선 확인");
    const [columns, rejected, accepted] = parseDataCsv(assetVersionCsv(record));
    expect(rejected.slice(columns.indexOf("마지막 이미지 검토 결정"), columns.indexOf("당시 검토 메모") + 1)).toEqual(["반려", new Date(record.updatedAt + 2).toISOString(), "당시 이벤트에 미기록"]);
    expect(accepted.slice(columns.indexOf("마지막 이미지 검토 결정"), columns.indexOf("당시 검토 메모") + 1)).toEqual(["채택", new Date(record.updatedAt + 3).toISOString(), "외곽선 확인"]);
  });

  it("수정본 보고서에 제출 당시 기준 시안에 있던 의견만 연결한다", async () => {
    let record = createAsset(project, spec({ alpha: "any" }));
    record = (await addAssetImage(project, record.id, record.revision, input())).record;
    const candidateId = record.candidates[0].id;
    const feedback = { source: "team", author: "아티스트", candidateId };
    record = addRetouchComment(project, record.id, record.revision, { ...feedback, notes: "외곽선을 밝게" });
    record = (await addAssetImage(project, record.id, record.revision, input({ action: "add-retouch",
      parentId: candidateId, artist: "담당자", notes: "경계 밝기 수정", base64: png(true) }))).record;
    record = addRetouchComment(project, record.id, record.revision, { ...feedback, notes: "다음 작업 요청" });
    const report = assetReviewReport(record);
    expect(report).toContain("다음 작업 요청");
    const submitted = report.split("제출 전 기준 시안 의견");
    expect(submitted).toHaveLength(2);
    expect(submitted[1]).toContain("외곽선을 밝게");
    expect(submitted[1]).not.toContain("다음 작업 요청");
  });

  it("옛 원본에 사용권 상태가 빠져도 리터치의 사용자 확인을 원본에 적용하지 않는다", async () => {
    const { assetLicense } = await import("../shared/asset-license");
    let record = createAsset(project, spec({ alpha: "any" }));
    record = (await addAssetImage(project, record.id, record.revision, input())).record;
    const original = record.candidates[0];
    record = (await addAssetImage(project, record.id, record.revision, input({ action: "add-retouch", parentId: original.id,
      artist: "담당자", origin: "human_made", notes: "예고색 조정", base64: png(true) }))).record;
    const [parent, child] = record.candidates;
    child.provenance.licenseStatus = "user_confirmed";
    Reflect.deleteProperty(parent.provenance, "licenseStatus");
    expect(assetLicense(record, child)).toEqual({ status: "unknown", source: parent });
    const approved = await approve(record, { candidateId: child.id });
    const summary = summarizeAsset({ ...record, approval: approved.approval });
    expect(summary.images?.find(image => image.id === child.id)).toMatchObject({ license: "unknown", licenseBasisId: parent.id });
    expect(summary.approvedImage).toMatchObject({ id: child.id, license: "unknown",
      licenseBasis: { id: parent.id, version: 1, name: parent.name } });
    record.references.push({ ...parent, name: "참고 원본.png" });
    const [columns, first, second] = parseDataCsv(assetVersionCsv(record));
    expect(first[columns.indexOf("파일 사용권")]).toBe("확인 필요");
    expect(second[columns.indexOf("파일 사용권")]).toBe("사용자 확인");
    expect(second[columns.indexOf("기준 버전 포함 사용권")]).toBe("확인 필요");
    const report = assetReviewReport(record);
    expect(report.split("파일 사용권 · 확인 필요")).toHaveLength(3);
    expect(report).not.toContain("undefined");
    parent.provenance.licenseStatus = "restricted";
    expect(assetLicense(record, child)).toEqual({ status: "restricted", source: parent });
    expect(summarizeAsset(record).images?.find(image => image.id === child.id)).toMatchObject({ license: "restricted", licenseBasisId: parent.id });
  });
  it("저장된 복원 결정에서 직전 승인본을 찾고 불완전한 과거 기록은 미기록으로 남긴다", async () => {
    let record = createAsset(project, spec({ alpha: "any" }));
    record = (await addAssetImage(project, record.id, record.revision, input())).record;
    record = await approve(record);
    const original = record.candidates[0];
    record = (await addAssetImage(project, record.id, record.revision, input({ action: "add-retouch", parentId: original.id,
      artist: "담당자", origin: "human_made", notes: "수정", base64: png(true) }))).record;
    const target = record.candidates[1].id;
    for (const invalid of [target, "missing-candidate"]) {
      await expect(approve(record, { candidateId: target, comparisonBaselineId: invalid })).rejects.toThrow("비교 기준");
      expect(readAsset(project, record.id)).toEqual(record);
    }
    await expect(approve(record, { candidateId: target, author: " ".repeat(81) })).rejects.toThrow("검토자 이름");
    expect(readAsset(project, record.id)).toEqual(record);
    record = await approve(record, { candidateId: target, comparisonBaselineId: original.id, author: "  아트 리드  " });
    const restore = { action: "restore-version", candidateId: original.id, author: "복원 담당" };
    await expect(approve(record, { ...restore, notes: " " })).rejects.toThrow("복원 이유");
    expect(readAsset(project, record.id)).toEqual(record);
    await approve(record, restore);
    const reopened = readAsset(project, record.id);
    expect(reopened.approval?.candidateId).toBe(original.id);
    expect(assetReviewReport(reopened)).toContain("복원 직전 승인본 · 시안 2 · test.png");
    const [columns, restored, accepted] = parseDataCsv(assetVersionCsv(reopened));
    const display = columns.indexOf("마지막 결정 당시 화면 비교 기준");
    const reference = columns.indexOf("아트 보관함 검색용 비교 기준 참조");
    expect(accepted[display]).toBe("시안 1 · test.png");
    expect(accepted[reference]).toBe([project, record.id, original.id].join("/"));
    expect(restored[display]).toBe("");
    expect(restored[reference]).toBe("");
    expect(accepted[columns.indexOf("마지막 결정 검토자")]).toBe("아트 리드");
    expect(restored[columns.indexOf("마지막 결정 검토자")]).toBe("복원 담당");
    expect(assetReviewReport(reopened)).toContain("결정 검토자 · 복원 담당");
    reopened.history.splice(-2, 1);
    expect(assetReviewReport(reopened)).toContain("복원 직전 승인본 · 미기록");
  });

  it("사람이 수정해도 AI 원본 기록을 보존하고 출처 미확인 파일은 그대로 표시한다", async () => {
    let record = createAsset(project, spec());
    record = (await addAssetImage(project, record.id, record.revision, input({ origin: "ai_generated" }))).record;
    const original = record.candidates[0];
    record = (await addAssetImage(project, record.id, record.revision, input({ action: "add-retouch", parentId: original.id,
      artist: "리터치 담당", notes: "외곽선 수정", origin: "human_made", base64: png(false, false, 7), name: "수정.png" }))).record;
    record = (await addAssetImage(project, record.id, record.revision, input({ base64: png(false, false, 9) }))).record;
    const reopened = readAsset(project, record.id);
    expect(reopened.candidates[1].origin).toBe("human_made");
    expect(recordedAiSource(reopened, reopened.candidates[1])?.id).toBe(original.id);
    expect(recordedAiSource(reopened, reopened.candidates[2])).toBeUndefined();
    const child = reopened.candidates[1];
    const approvedUnknown = await approve(reopened, { candidateId: reopened.candidates[2].id });
    expect(summarizeAsset(approvedUnknown).approvedImage).toMatchObject({ version: 3, lineage: "unknown" });
    expect(summarizeAsset(approvedUnknown).approvedImage?.aiSourceVersion).toBeUndefined();
    const approvedChild = await approve(approvedUnknown, { candidateId: child.id });
    expect(summarizeAsset(approvedChild).approvedImage).toMatchObject({ version: 2, lineage: "ai", aiSourceVersion: 1 });
    const classify = (candidates: typeof reopened.candidates) => assetLineage({ candidates }, child).status;
    expect(classify([{ ...original, origin: "human_made" }, child])).toBe("human");
    expect(classify([{ ...original, origin: "unknown" }, child])).toBe("unknown");
    expect(classify([child])).toBe("unknown");
    expect(classify([{ ...original, origin: "human_made", retouch: { ...child.retouch!, parentId: child.id } }, child])).toBe("unknown");
    const csv = assetVersionCsv({ ...reopened, spec: { ...reopened.spec, title: '=1, "둘"\n다음 줄' } });
    const [headings, ...versions] = parseDataCsv(csv);
    expect(versions).toHaveLength(3);
    const values = (column: string) => versions.map(row => row[headings.indexOf(column)]);
    expect(values("원본부터 이 시안까지의 제작 경로")).toEqual(["AI 사용 기록 있음", "AI 사용 기록 있음", "제작 경로 확인 필요"]);
    expect(values("기록된 제작 방식")).toEqual(["AI 생성", "사람 직접 제작", "미확인"]);
    expect(values("계보에서 확인된 AI 사용")).toEqual(["시안 1 · test.png", "시안 1 · test.png", "확인된 기록 없음"]);
    expect(values("에셋 제목")[0]).toBe("'=1, \"둘\"\n다음 줄");
    const report = assetReviewReport(reopened);
    expect(report).toContain("기록된 제작 방식 · 사람 직접 제작\n계보에서 확인된 AI 사용 · 시안 1 · test.png");
    expect(report).toContain("기록된 제작 방식 · 미확인\n계보에서 확인된 AI 사용 · 확인된 기록 없음");
  });

  it("OBJ 검토 대기는 파일 해시와 마지막 백업 복원 이후의 결정에 따른다", async () => {
    let record = createAsset(project, spec());
    record = (await addAssetImage(project, record.id, record.revision, input())).record;
    const candidateId = record.candidates[0].id;
    const source = { candidateId, name: "grip.OBJ", bytes: 24, sha256: "a".repeat(64), addedAt: 1 };
    const entry = { action: "mesh_review", at: 2, candidateId, meshHash: source.sha256, decision: "approved" as const };
    const summary = (history: typeof record.history) => summarizeAsset({ ...record, editableSources: [source], history });
    expect(summary([entry]).pendingMeshes).toEqual([]);
    const rejection = { ...entry, decision: "rejected" as const };
    expect(summary([rejection]).rejectedMeshes?.map(item => item.id)).toEqual([candidateId]);
    expect(summary([rejection, entry]).rejectedMeshes).toEqual([]);
    expect(summary([rejection, { at: 3, action: "restored_requires_review" }]).rejectedMeshes).toEqual([]);
    expect(summary([{ ...entry, decision: "rejected" }]).pendingMeshes).toEqual([]);
    const pending = [{ id: candidateId, version: 1, name: "grip.OBJ" }];
    expect(summary([{ ...entry, meshHash: "b".repeat(64) }]).pendingMeshes).toEqual(pending);
    expect(summary([entry, { at: 3, action: "restored_requires_review" }]).pendingMeshes).toEqual(pending);
    const reviewed = { ...entry, meshProvenance: { origin: "mixed" as const, license: "restricted" as const, notes: "내부 시안 전용" } };
    expect(summary([reviewed]).meshRights).toEqual([{ ...pending[0], license: "restricted" }]);
    expect(summary([reviewed, { at: 3, action: "restored_requires_review" }]).meshRights?.[0].license).toBe("unknown");
    expect(summary([{ ...reviewed, meshHash: "b".repeat(64) }]).meshRights?.[0].license).toBe("unknown");
    const csvRow = (history: typeof record.history) => {
      const [columns, row] = parseDataCsv(assetVersionCsv({ ...record, editableSources: [source], history }));
      return Object.fromEntries(columns.map((key, index) => [key, row[index]]));
    };
    expect(csvRow([reviewed])).toMatchObject({ "편집 원본 파일명": source.name, "편집 원본 SHA-256": source.sha256,
      "OBJ 검토 상태": "승인", "OBJ 제작 방식": "AI와 사람 공동 작업", "OBJ 상업 사용권": "사용 제한", "OBJ 출처·사용권 근거": "내부 시안 전용" });
    for (const history of [[{ ...reviewed, meshHash: "b".repeat(64) }], [reviewed, { at: 3, action: "restored_requires_review" }]]) {
      expect(csvRow(history)).toMatchObject({ "OBJ 검토 상태": "검토 대기", "OBJ 상업 사용권": "확인 필요", "OBJ 출처·사용권 근거": "" });
    }
  });

  it("보고서에 각 OBJ 검토 당시의 출처와 권리 근거를 남긴다", () => {
    const record = createAsset(project, spec());
    const event = { action: "mesh_review", at: 1, decision: "rejected" as const, meshHash: "c".repeat(64), author: "검토자" };
    const report = assetReviewReport({ ...record, history: [event, { ...event, at: 2, decision: "approved",
      meshProvenance: { origin: "mixed", license: "restricted", notes: "내부 시안에 한해 사용" } }] });
    const [rejected, approved] = report.split(" · 메시 승인");
    expect(rejected).toContain("OBJ 제작 경위 · 미확인\nOBJ 상업 사용권 · 확인 필요\nOBJ 출처·사용권 근거 · 당시 이벤트에 미기록");
    expect(approved).toContain("OBJ 제작 경위 · AI와 사람 공동 작업\nOBJ 상업 사용권 · 사용 제한\nOBJ 출처·사용권 근거 · 내부 시안에 한해 사용");
  });

  it("반려 당시 기준 버전에서 나중에 제출한 다른 OBJ만 후속 검토로 연결한다", async () => {
    let record = createAsset(project, spec());
    record = (await addAssetImage(project, record.id, record.revision, input())).record;
    const parent = record.candidates[0];
    const child = { ...parent, id: "image-" + "c".repeat(64), retouch: { parentId: parent.id, artist: "팀원", notes: "수정" } };
    const base = { name: "grip.obj", candidateId: parent.id, sha256: "a".repeat(64), bytes: 120, addedAt: 1 };
    const corrected = { ...base, candidateId: child.id, sha256: "b".repeat(64) };
    const reject = { action: "mesh_review", decision: "rejected" as const, at: 10, candidateId: parent.id, meshHash: base.sha256 };
    const submit = { action: "image_added", imageId: child.id, at: 10 };
    const summary = (history: typeof record.history, source = corrected) => summarizeAsset({
      ...record, candidates: [parent, child], editableSources: [base, source], history,
    }).rejectedMeshes?.[0]?.followUps;
    expect(summary([reject, submit])).toEqual([{ id: child.id, version: 2, name: "grip.obj", status: "pending" }]);
    expect(summary([submit, reject])).toEqual([]);
    expect(summary([reject, submit, { ...reject }])).toEqual([]);
    expect(summary([reject, submit], { ...corrected, sha256: base.sha256 })).toEqual([]);
    expect(summary([reject, submit], { ...corrected, name: "grip.psd" })).toEqual([]);
  });

  it("프리팹 선택·준비와 실행 증거를 구분하고 이전 기록이나 불일치를 검증 완료로 표시하지 않는다", () => {
    const record = createAsset(project, spec());
    const target = { at: Date.now(), prefabPath: "Assets/Props/Grip.prefab",
      original: "a".repeat(32) + "/12", next: "b".repeat(32) + "/23",
      prefabHash: "c".repeat(64), appliedHash: "d".repeat(64) };
    const verify = (observed: string, diskHash: string) => ({ source: "unity-coplay", observed, diskHash });
    const reportFor = (action: string, verification?: ReturnType<typeof verify>) =>
      assetReviewReport({ ...record, history: [{ ...target, action, verification }] });
    const applied = "unity_prefab_applied", restored = "unity_prefab_restored";
    const good = verify(target.next, target.appliedHash);
    expect(reportFor("unity_prefab_selected", good)).toContain("대상 프리팹 선택");
    expect(reportFor("unity_prefab_prepared", good)).not.toContain("대조 완료");
    expect(reportFor(applied)).toContain("실행 세부 증거 미기록");
    expect(reportFor(applied, good)).toContain("확인한 메시 · " + target.next);
    expect(reportFor(restored, verify(target.original, target.prefabHash))).toContain("확인한 메시 · " + target.original);
    expect(reportFor(restored, good)).toContain("재검토 필요");
    expect(reportFor(applied, verify(target.next, target.prefabHash))).toContain("재검토 필요");
  });

  it("원본 슬롯 네 개를 채운 뒤 연속 리터치와 계보를 백업·복원한다", async () => {
    let record = createAsset(project, spec());
    const raster = (width: number) => {
      const canvas = createCanvas(32, 32);
      canvas.getContext("2d").fillRect(0, 0, (width % 32) + 1, Math.floor(width / 32) + 2);
      return canvas.toBuffer("image/png").toString("base64");
    };
    for (let n = 1; n <= 4; n++) {
      record = (await addAssetImage(project, record.id, record.revision, input({ base64: raster(n) }))).record;
    }
    await expect(addAssetImage(project, record.id, record.revision, input({ base64: raster(5) }))).rejects.toThrow(/원본 시안/);
    for (let n = 5; n <= 36; n++) {
      const parentId = record.candidates.at(-1)!.id;
      record = (await addAssetImage(project, record.id, record.revision, input({
        action: "add-retouch", artist: "검증 아티스트", notes: "후속 수정", parentId, base64: raster(n),
      }))).record;
      expect(record.candidates.at(-1)?.retouch?.parentId).toBe(parentId);
    }
    const target = record.candidates.at(-1)!;
    const feedback = { candidateId: target.id, source: "ai", author: "외부 모델", notes: "예고선의 끝부분을 검토하세요" };
    const oldRevision = record.revision;
    const beforeApproval = record.approval;
    record = addRetouchComment(project, record.id, oldRevision, feedback);
    expect(record.approval).toEqual(beforeApproval);
    const summary = listAssetSummaries(project).find(item => item.id === record.id)!;
    expect(summary.commentedVersions).toEqual([{ id: target.id, version: 36, count: 1 }]);
    expect(JSON.stringify(summary)).not.toContain(feedback.notes);
    expect(record.history.at(-1)).toMatchObject({ action: "retouch_comment", ...feedback });
    expect(() => addRetouchComment(project, record.id, oldRevision, feedback)).toThrow(/버전/);
    expect(() => addRetouchComment(project, record.id, record.revision, { ...feedback, candidateId: "missing" })).toThrow(/시안 버전/);
    const next = { action: "add-retouch", artist: "검증", notes: "다음 버전", parentId: record.candidates.at(-1)!.id };
    await expect(addAssetImage(project, record.id, record.revision, input({ ...next, base64: raster(37) }))).rejects.toThrow(/리터치본/);
    const retry = await addAssetImage(project, record.id, record.revision, input({ ...next, base64: raster(36) }));
    expect(retry.duplicate).toBe(true);
    expect(retry.record.revision).toBe(record.revision);
    const sourceFeedback = { ...feedback, source: "team", candidateId: record.candidates[0].id };
    record = addRetouchComment(project, record.id, record.revision, sourceFeedback);
    const copy = restoreProjectBackup(createProjectBackup({ root: temp }).buffer, { root: temp });
    expect(copy.assetsNeedingReview).toBe(1);
    expect(readAsset(copy.imported[0].id, record.id).history).toContainEqual(expect.objectContaining(feedback));
    expect(readAsset(copy.imported[0].id, record.id).history).toContainEqual(expect.objectContaining({ ...sourceFeedback, action: "source_comment" }));
    expect(readAsset(copy.imported[0].id, record.id).candidates).toEqual(record.candidates);
  });

  it("요청 명세를 저장하고 잘못된 크기·팔레트·JPEG 투명 요구를 거부한다", () => {
    const record = createAsset(project, spec()); expect(record.status).toBe("draft"); expect(record.approval).toBeNull();
    for (const patch of [{ width: 0 }, { height: 2.5 }, { width: 8192, height: 8192 }, { format: "jpeg" }, { palette: ["red"] }]) expect(() => createAsset(project, spec(patch))).toThrow();
  });
  it("목록 캐시가 저장 변경과 외부 손상을 반영하며 호출자의 변조를 보존하지 않는다",async()=>{
    const record=createAsset(project,spec());const first=listAssetSummaries(project);first[0].title="변조";
    expect(listAssetSummaries(project)[0].title).toBe(record.spec.title);
    const added=await addAssetImage(project,record.id,record.revision,input());
    expect(listAssetSummaries(project)[0]).toMatchObject({revision:added.record.revision,candidates:1,status:"review"});
    fs.writeFileSync(path.join(directory(),"asset-pipeline",`${record.id}.json`),"{}");
    expect(()=>listAssetSummaries(project)).toThrow(/손상/);
  });
  it("실제 픽셀을 검사하고 원본·제작 설정을 유지하며 중복 보존을 방지한다", async () => {
    const record = createAsset(project, spec()), original = input();
    const added = await addAssetImage(project, record.id, record.revision, original);
    expect(added.record.candidates[0]).toMatchObject({ base64: original.base64, inspection: { passed: true }, raster: { width: 32, height: 32, transparentPixels: 768, visiblePixels: 256, sampledColors: ["#6de0a5"] } });
    expect(added.record.approval).toBeNull();
    const again = await addAssetImage(project, record.id, added.record.revision, { ...original, name: "다른 이름.png" });
    expect(again.duplicate).toBe(true); expect(again.record.revision).toBe(added.record.revision);
    await expect(addAssetImage(project, record.id, added.record.revision, { ...original, kind: "reference",
      origin: "human_made", provenance: { ...original.provenance, licenseStatus: "user_confirmed", licenseNotes: "별도 근거" } }))
      .rejects.toThrow(/시안·참고 구분, 제작 방식, 사용권 상태, 사용권 근거/);
    expect(readAsset(project, record.id)).toEqual(added.record);
  });
  it("무동의 보존과 읽을 수 없는 이미지는 기록하지 않는다", async () => {
    const record = createAsset(project, spec());
    await expect(addAssetImage(project, record.id, record.revision, input({ consent: false }))).rejects.toThrow(/동의/);
    await expect(addAssetImage(project, record.id, record.revision, input({ base64: Buffer.from("<svg/>").toString("base64") }))).rejects.toThrow();
    expect(readAsset(project, record.id)).toEqual(record);
  });
  it.each([
    [{ width: 64 }, false, false], [{ alpha: "transparent" }, true, false], [{ alpha: "opaque" }, false, false], [{ alpha: "any" }, false, true], [{ format: "jpeg", alpha: "any" }, false, false],
  ])("규격 불일치 %j는 시안으로 보존하되 승인하지 않는다", async (patch, opaque, blank) => {
    const record = createAsset(project, spec(patch));
    const added = await addAssetImage(project, record.id, record.revision, input({ base64: png(opaque as boolean, blank as boolean) }));
    expect(added.record.candidates[0].inspection?.passed).toBe(false);
    await expect(approve(added.record)).rejects.toThrow(/규격/); expect(readAsset(project, record.id).approval).toBeNull();
  });
  it("사용자 스타일 확인·메모·라이선스 주의 확인이 없으면 승인하지 않는다", async () => {
    const record = createAsset(project, spec()); const { record: candidate } = await addAssetImage(project, record.id, record.revision, input());
    for (const extra of [{ confirmed: false }, { styleReviewed: false }, { notes: "" }, { acknowledgeLicense: false }]) await expect(approve(candidate, extra)).rejects.toThrow();
    const approved = await approve(candidate); expect(approved.status).toBe("approved"); expect(approved.approval?.licenseStatus).toBe("unknown");
    await expect(addAssetImage(project, record.id, approved.revision, input())).rejects.toThrow(/미승인/);
    expect(fs.existsSync(path.join(temp, "Assets"))).toBe(false);
  });
  it("사용 제한 상태는 승인하지 않으며 사용자 확인에는 근거를 요구한다", async () => {
    const record = createAsset(project, spec());
    await expect(addAssetImage(project, record.id, record.revision, input({ provenance: { ...input().provenance, licenseStatus: "user_confirmed" } }))).rejects.toThrow(/근거/);
    const { record: added } = await addAssetImage(project, record.id, record.revision, input({ provenance: { ...input().provenance, licenseStatus: "restricted" } }));
    await expect(approve(added)).rejects.toThrow(/제한/);
  });
  it("참고 이미지의 규격을 시안에 강요하지 않으며 참고만으로 승인하지 않는다", async () => {
    const record = createAsset(project, spec({ width: 64 }));
    const { record: added } = await addAssetImage(project, record.id, record.revision, input({ kind: "reference" }));
    expect(added.status).toBe("draft"); expect(added.references[0].inspection).toBeNull();
    await expect(approveAsset(project, record.id, added.revision, { candidateId: added.references[0].id, confirmed: true, styleReviewed: true })).rejects.toThrow(/시안/);
  });
  it("기존 갤러리에서 제작 정보를 복사하고 원본 파일은 변경하지 않는다", async () => {
    const record = createAsset(project, spec()), root = path.join(directory(), "art"); fs.mkdirSync(root);
    const original = Buffer.from(png(), "base64"); fs.writeFileSync(path.join(root, "123.png"), original);
    fs.writeFileSync(path.join(root, "123.json"), JSON.stringify({ provider: "local", prompt: "mint icon", negative: "text" }));
    const copied = await copyGalleryAsset(project, record.id, record.revision, { ts: 123, consent: true });
    expect(copied.record.candidates[0].provenance).toMatchObject({ source: "art/123.png", tool: "기존 갤러리 · local", licenseStatus: "unknown" });
    expect(copied.record.candidates[0].provenance.settings).toContain("mint icon"); expect(fs.readFileSync(path.join(root, "123.png"))).toEqual(original);
  });
  it("동시 쓰기·낡은 버전·연결된 저장 경로를 차단한다", async () => {
    const record = createAsset(project, spec());
    await expect(addAssetImage(project, record.id, record.revision + 1, input())).rejects.toThrow(/다시/);
    const lease = acquireWorkspaceLease(directory(), { action: "other" });
    try { expect(() => createAsset(project, spec())).toThrow(/잠금/); } finally { lease.release(); }
    const outside = path.join(temp, "outside"); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, "project.json"), "{}");
    fs.symlinkSync(outside, path.join(temp, "workspace/projects/linked"), "junction");
    expect(() => createAsset("linked", spec())).toThrow(/실제 폴더/);
  });
  it("승인 이후 출처 조작을 감지하고 복원본에는 승인을 상속하지 않는다", async () => {
    const record = createAsset(project, spec()); const { record: added } = await addAssetImage(project, record.id, record.revision, input());
    const approved = await approve(added);
    const backup = createProjectBackup({ root: temp }); const restored = restoreProjectBackup(backup.buffer, { root: temp });
    const copy = readAsset(restored.imported[0].id, record.id); expect(copy.status).toBe("review"); expect(copy.approval).toBeNull(); expect(copy.candidates).toEqual(approved.candidates);
    expect(copy.history.at(-1)).toMatchObject({ action: "restored_requires_review", candidateId: approved.approval!.candidateId });
    expect(summarizeAsset(copy).needsRestoreReview).toBe(true);
    expect(summarizeAsset(copy).restoreCandidateId).toBe(approved.approval!.candidateId);
    expect(summarizeAsset(approved).restoreCandidateId).toBeUndefined();
    expect(summarizeAsset(approved).needsRestoreReview).toBe(false);
    const altered = structuredClone(approved); altered.candidates[0].provenance.licenseNotes = "조작";
    fs.writeFileSync(path.join(directory(), "asset-pipeline", `${record.id}.json`), JSON.stringify(altered));
    expect(() => readAsset(project, record.id)).toThrow(/승인 출처/);
  });
});
