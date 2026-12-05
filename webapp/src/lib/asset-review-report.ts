import {psdSummary} from "./psd-review";
import { spreadsheetCsv } from "./csv-export";
import { originLabels as origins, assetLineage, lineageLabels } from "../../shared/asset-origin";
import { currentMeshReview, meshReworkRequests } from "../../shared/mesh-rework";
import { assetLicense, fileLicenseStatus, licenseLabel, licenseLabels as rights } from "../../shared/asset-license";
import type { AssetRecord } from "../../server/asset-store.mjs";



import { literal } from "./markdown-literal";

export function approvalBlockReason(image: AssetRecord["candidates"][number], license: keyof typeof rights) {
  const reasons = [];
  if (image.inspection?.passed === false) reasons.push("규격 미통과 · " + (image.inspection.errors?.join(" / ") || "파일 규격을 확인하세요."));
  if (license === "restricted") reasons.push("이 시안 또는 기준 시안에 사용 제한이 있습니다.");
  return reasons.join(" ");
}

export function reviewSourceLabel(source: AssetRecord["history"][number]["source"]) {
  return source === "local_ai" ? "로컬 AI" : source === "ai" ? "외부 AI" : "팀원";
}

export function commentRecordedAt(at: number) {
  const date = new Date(at);
  return Number.isFinite(at) && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

export function unitySizeSummary(evidence: NonNullable<AssetRecord["unitySettings"]>[number]) {
  const size = ({ width = 0, height = 0 } : { width?: number; height?: number } = {}) =>
    Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0
      ? `${width}×${height}` : "미기록";
  const sizes = `원본 ${size(evidence.sourceSize)} · 적용 전 ${size(evidence.beforeSize)} · 적용 후 ${size(evidence.observed)}`;
  if (!evidence.observed.spriteLoaded) return sizes;
  const density = (n?: number) => typeof n === "number" && Number.isFinite(n) && n > 0 ? String(n) : "미기록";
  return sizes + ` · Sprite 픽셀/유닛 적용 전 ${density(evidence.beforePixelsPerUnit)} → 적용 후 ${density(evidence.observed.spritePixelsPerUnit)}`;
}

export function candidateLabel(record: AssetRecord, id: string) {
  const index = record.candidates.findIndex(image => image.id === id);
  return index < 0 ? id : `시안 ${index + 1} · ${record.candidates[index].name}`;
}

export const alphaLabels = {
  transparent: "반투명 또는 완전 투명 픽셀 필요",
  clear_pixels: "완전 투명 픽셀 필요",
  opaque: "전체 불투명",
  any: "제한 없음",
} as const;

export function alphaSummary(raster: AssetRecord["candidates"][number]["raster"]) {
  if (![raster.visiblePixels, raster.transparentPixels].every(Number.isSafeInteger))
    return "픽셀 투명도 집계 미확인";
  const total = raster.width * raster.height;
  const clear = total - raster.visiblePixels;
  const partial = raster.transparentPixels - clear;
  const opaque = total - raster.transparentPixels;
  if (![clear, partial, opaque].every(value => Number.isSafeInteger(value) && value >= 0 && value <= total))
    return "픽셀 투명도 집계 미확인";
  if (opaque === total) return `전체 불투명 · ${total.toLocaleString("ko-KR")}픽셀`;
  return `완전 투명 ${clear.toLocaleString("ko-KR")}개 · 반투명 ${partial.toLocaleString("ko-KR")}개 · 불투명 ${opaque.toLocaleString("ko-KR")}개`;
}

export function approvalBeforeRestore(record: AssetRecord, index: number) {
  const decision = record.history[index];
  const previous = record.history[index - 1];
  if (decision.action !== "approved" || !decision.restored || previous?.action !== "approval_superseded") return undefined;
  return previous.approval?.candidateId;
}

export function candidateTransfers(record: AssetRecord, image: AssetRecord["candidates"][number]) {
  return record.transfers?.filter(item => item.candidateId === image.id && item.sha256 === image.raster.sha256) ?? [];
}

export function candidateBuildComparisons(record: AssetRecord, imageId: string) {
  return (record.buildEvidence ?? []).filter(item =>
    item.candidateIds.A === imageId || item.candidateIds.B === imageId);
}

export function transferLoadingSummary(record: AssetRecord, transfer: NonNullable<AssetRecord["transfers"]>[number]) {
  const check = record.unitySettings?.filter(item =>
    item.at >= transfer.at && item.workdir === transfer.workdir && item.imagePath === transfer.imagePath &&
    item.sha256 === transfer.sha256 && item.status === "import_settings_verified" && item.observed.textureLoaded).at(-1);
  if (!check) return "파일 복사 · 이 전송 이후의 이미지 로딩 확인 기록 없음";
  const kind = check.observed.spriteLoaded ? "Sprite" : "Texture";
  return `파일 복사 · ${new Date(check.at).toISOString()} ${kind} 로딩 확인 · ${unitySizeSummary(check)} · 당시 이미지 기준`;
}

function inspectionLabel(check: AssetRecord["candidates"][number]["inspection"]) {
  if (check?.passed === true) return "통과";
  if (check?.passed === false) return "미통과";
  return "기록 없음";
}

type Candidate = AssetRecord["candidates"][number];
type Decision = AssetRecord["history"][number];

export function requestLines(image?: Candidate) {
  return image?.artRequest?.brief.split(/\r\n|[\n\r\u2028\u2029]/).filter(line => line.trim()) ?? [];
}

export function requestReviewLabel(image?: Candidate, event?: Decision) {
  const count = requestLines(image).length;
  const review = event?.requestReview;
  if (review) {
    if (!count || !image?.retouch || event.action !== "approved" || event.restored || !event.author?.trim() ||
        event.candidateId !== image.id || review.sha !== image.artRequest?.sha || review.count !== count)
      return "요청 확인 기록 불일치 · 재검토 필요";
    return "검토자 확인 기록 · " + count + "/" + count;
  }
  if (!image?.retouch) return "";
  if (!image.artRequest) return "대조한 요청 없음";
  if (!count) return "요청문 비어 있음";
  if (!event) return "요청 검토 대기";
  if (event.restored) return "이전 승인본 복원 · 항목 재확인 기록 없음";
  if (event.action === "retouch_rejected") return "반려 · 항목 확인 기록 없음";
  return "채택 당시 항목 확인 기록 없음";
}

export function assetVersionCsv(record: AssetRecord) {
  const headings = ["프로젝트", "에셋 ID", "에셋 제목", "대장 개정", "시안 번호", "파일명", "이미지 SHA-256", "기준 시안",
    "기록된 제작 방식", "계보에서 확인된 AI 사용", "리터치 담당자", "수정 내용", "제작 도구", "모델", "출처", "파일 사용권",
    "파일 사용권 근거", "기준 버전 포함 사용권", "현재 승인본", "사용권 판정 기준 시안", "기준 시안 사용권 근거",
    "편집 원본 파일명", "편집 원본 SHA-256", "OBJ 검토 상태", "OBJ 제작 방식", "OBJ 상업 사용권", "OBJ 출처·사용권 근거", "원본부터 이 시안까지의 제작 경로",
    "마지막 이미지 검토 결정", "결정 시각 (UTC)", "당시 검토 메모", "등록 당시 규격 검사", "규격 검사 오류",
    "시안 ID·해시 일치 Unity 복사 횟수", "마지막 복사 시각 (UTC)", "마지막 Unity 프로젝트", "마지막 Unity 상대 경로", "마지막 복사 당시 확인 범위",
    "아트 보관함 검색용 시안 참조", "Windows 실행 비교 기록 수", "Windows 실행 비교별 역할 · 빌드 GUID · 기록 ID",
    "마지막 결정 당시 화면 비교 기준", "아트 보관함 검색용 비교 기준 참조", "마지막 결정 검토자", "대조한 요청 SHA-256", "요청 항목 수", "마지막 결정의 요청 확인", "PSD 레이어 구조"];
  const lastDecision = new Map<string, AssetRecord["history"][number]>();
  for (const event of record.history) {
    if (event.candidateId && (event.action === "approved" || event.action === "retouch_rejected")) {
      lastDecision.set(event.candidateId, event);
    }
  }
  const rows = record.candidates.map((image, index) => {
    const lineage = assetLineage(record, image);
    const ai = lineage.aiSource;
    const license = assetLicense(record, image);
    const source = record.editableSources?.find(file => file.candidateId === image.id);
    const obj = source?.name.toLowerCase().endsWith(".obj") ? source : undefined;
    const review = obj && currentMeshReview(record, obj);
    const provenance = review?.meshProvenance;
    const decision = lastDecision.get(image.id);
    const copies = candidateTransfers(record, image);
    const comparisons = candidateBuildComparisons(record, image.id);
    const lastCopy = copies.at(-1);
    const decisionLabel = !decision ? "기록 없음" : decision.action === "retouch_rejected" ? "반려" : decision.restored ? "이전 승인본 복원" : "채택";
    return [record.project, record.id, record.spec.title, String(record.revision), String(index + 1), image.name, image.raster.sha256,
      image.retouch ? candidateLabel(record, image.retouch.parentId) : "원본 시안", origins[image.origin ?? "unknown"],
      ai ? candidateLabel(record, ai.id) : "확인된 기록 없음", image.retouch?.artist, image.retouch?.notes, image.provenance.tool,
      image.provenance.model, image.provenance.source, rights[fileLicenseStatus(image.provenance.licenseStatus)], image.provenance.licenseNotes,
      rights[license.status], record.approval?.candidateId === image.id ? "예" : "아니요",
      license.source && candidateLabel(record, license.source.id), license.source?.provenance.licenseNotes,
      source?.name, source?.sha256, obj ? { approved: "승인", rejected: "반려", pending: "검토 대기" }[review?.decision ?? "pending"] : "",
      obj && origins[provenance?.origin ?? "unknown"], obj && rights[provenance?.license ?? "unknown"], provenance?.notes, lineageLabels[lineage.status],
      decisionLabel, decision && new Date(decision.at).toISOString(), decision && (decision.notes || "당시 이벤트에 미기록"),
      inspectionLabel(image.inspection), image.inspection?.errors?.join("\n"),
      String(copies.length), lastCopy && new Date(lastCopy.at).toISOString(), lastCopy?.workdir, lastCopy?.imagePath,
      lastCopy ? transferLoadingSummary(record, lastCopy) : "이 시안으로 확인된 복사 기록 없음",
      [record.project, record.id, image.id].join("/"), String(comparisons.length), comparisons.map(item => {
        const role = item.candidateIds.B === image.id ? "B" : "A";
        return [role === "A" ? "기준 A" : "리터치 B", item.report.builds[role].BuildGUID, item.id].join(" · ");
      }).join("\n"), decision?.comparisonBaselineId && candidateLabel(record, decision.comparisonBaselineId),
      decision?.comparisonBaselineId && [record.project, record.id, decision.comparisonBaselineId].join("/"), decision?.author, image.artRequest?.sha, image.artRequest ? String(requestLines(image).length) : "", requestReviewLabel(image,decision),psdSummary(source)];
  });
  return spreadsheetCsv([headings, ...rows]);
}

export function versionComments(history: AssetRecord["history"], id: string, end = history.length) {
  return history.filter((event,index) => index < end &&
    ["source_comment", "retouch_comment"].includes(event.action) && event.candidateId === id);
}
export function assetReviewReport(record: AssetRecord, { includeProjectPaths = false } = {}) {
  const projectLabel = (workdir: string) => includeProjectPaths ? workdir : workdir.split(/[\\/]/).filter(Boolean).at(-1) || "미기록";
  const name = (id: string) => candidateLabel(record, id);
  const lines = ["# 에셋 수정 이력", "", literal([
    record.spec.title, `프로젝트 ${record.project} · 에셋 ${record.id} · 대장 개정 ${record.revision}`,
    "현재 승인본 · " + (record.approval ? name(record.approval.candidateId) : "없음"),
    ...(record.approval ? ["승인 당시 사용권 · " + licenseLabel(record.approval.licenseStatus)] : []),
  ]), "", "## 원본과 리터치 버전", ""];
  lines.push("투명도 조건 · " + alphaLabels[record.spec.alpha], "");
  const meshRequests = meshReworkRequests(record);
  for (const image of record.candidates) {
    const edit = image.retouch;
    const source = record.editableSources?.find(entry => entry.candidateId === image.id);
    const request = meshRequests.get(image.id);
    const submittedAt = edit ? record.history.findIndex(event => event.action === "image_added" && event.imageId === image.id) : -1;
    const lineage = assetLineage(record, image);
    const aiSource = lineage.aiSource;
    const license = assetLicense(record, image);
    lines.push(literal([
      name(image.id), edit ? "기준 버전 · " + name(edit.parentId) : "원본 시안",
      "기록된 제작 방식 · " + origins[image.origin ?? "unknown"],
      "계보에서 확인된 AI 사용 · " + (aiSource ? name(aiSource.id) : "확인된 기록 없음"),
      "제작 경로 · " + lineageLabels[lineage.status],
      ...(image.artRequest ? ["수정 요청 · " + requestLines(image).length + "개 · SHA-256 " + image.artRequest.sha] : []),
      ...(edit ? ["리터치 담당자 · " + edit.artist, "수정 내용 · " + edit.notes] : []),
      "제작 도구 · " + image.provenance.tool, "출처 · " + (image.provenance.source || "미기록"),
      "기준 버전 포함 사용권 · " + rights[license.status] + (license.source && license.source !== image ? " · " + name(license.source.id) : ""),
      "파일 사용권 · " + rights[fileLicenseStatus(image.provenance.licenseStatus)] + " · " + (image.provenance.licenseNotes || "근거 미입력"),
      "이미지 SHA-256 · " + image.raster.sha256,
      "등록 당시 규격 검사 · " + inspectionLabel(image.inspection),
      ...(image.inspection?.errors ?? []).map(error => "규격 검사 오류 · " + error),
      "픽셀 투명도 · " + alphaSummary(image.raster),
      ...(edit ? source ? [
        "편집 원본 · " + source.name,
        "편집 원본 크기 · " + source.bytes + "바이트",
        "편집 원본 SHA-256 · " + source.sha256,
        ...(psdSummary(source) ? ["PSD 구조 · "+psdSummary(source)+" · 편집 가능성 별도 확인"] : []),
      ] : ["편집 원본 · 미첨부"] : []),
      ...(request?.candidateId ? [
        "제출 당시 기준 OBJ의 반려 · " + name(request.candidateId) + " · " + new Date(request.at).toISOString(),
        "반려자 · " + (request.author || "미기록"), "요청 내용 · " + (request.notes || "미기록"),
      ] : []),
      ...(edit ? versionComments(record.history, edit.parentId, submittedAt).map(event =>
        `제출 전 기준 시안 의견 · ${reviewSourceLabel(event.source)} · ${event.author} · ${commentRecordedAt(event.at) ?? "시각 미기록"}
${event.notes}`) : []),
      ...versionComments(record.history, image.id)
        .map(event => `검토 의견 · ${reviewSourceLabel(event.source)} · ${event.author} · ${commentRecordedAt(event.at) ?? "시각 미기록"}\n${event.notes}`),
    ]), "");
  }
  if (record.references.length) {
    lines.push("## 참고 이미지와 사용권", "");
    for (const [index, image] of record.references.entries()) {
      const info = image.provenance;
      lines.push(literal([
        `참고 ${index + 1} · ${image.name}`,
        "기록된 제작 방식 · " + origins[image.origin ?? "unknown"],
        "제작 도구 · " + info.tool, "모델 · " + (info.model || "미기록"),
        "출처 · " + (info.source || "미기록"),
        "파일 사용권 · " + rights[fileLicenseStatus(info.licenseStatus)] + " · " + (info.licenseNotes || "근거 미입력"),
        "이미지 SHA-256 · " + image.raster.sha256,
      ]), "");
    }
  }
  lines.push("## 검토 결정", "");
  const decisionStart = lines.length;
  for (const [index, event] of record.history.entries()) {
    if (!["approved", "retouch_rejected", "restored_requires_review", "mesh_review"].includes(event.action)) continue;
    const previousId = approvalBeforeRestore(record, index);
    const label = event.action === "restored_requires_review" ? "백업 복원 · 재검토 필요"
      : event.action === "mesh_review" ? (event.decision === "approved" ? "메시 승인" : "메시 반려")
      : event.action === "retouch_rejected" ? "반려" : event.restored ? "이전 승인본 복원" : "채택";
    const reviewStatus = ["approved","retouch_rejected"].includes(event.action)
      ? requestReviewLabel(record.candidates.find(image => image.id === event.candidateId), event) : "";
    lines.push(literal([new Date(event.at).toISOString() + " · " + label,
      ...(reviewStatus ? [reviewStatus] : []),
      ...(event.candidateId ? [name(event.candidateId)] : []),
      ...((event.action === "approved" || event.action === "retouch_rejected") && event.author ? ["결정 검토자 · " + event.author] : []),
      ...(event.comparisonBaselineId ? ["화면 비교 기준 · " + name(event.comparisonBaselineId)] : []),
      ...(event.action === "approved" && event.restored ? ["복원 직전 승인본 · " + (previousId ? name(previousId) : "미기록")] : []),
      ...(event.action === "mesh_review" ? [
        "메시 SHA-256 · " + event.meshHash, "검토자 · " + (event.author || "미기록"),
        "OBJ 제작 경위 · " + origins[event.meshProvenance?.origin ?? "unknown"],
        "OBJ 상업 사용권 · " + rights[event.meshProvenance?.license ?? "unknown"],
        "OBJ 출처·사용권 근거 · " + (event.meshProvenance?.notes || "당시 이벤트에 미기록"),
      ] : []),
      ...(event.action === "restored_requires_review" ? [] : ["사유 · " + (event.notes || "당시 이벤트에 미기록")]),
    ]), "");
  }
  if (lines.length === decisionStart) lines.push("기록된 결정이 없습니다.", "");
  if (record.transfers?.length) {
    lines.push("## Unity로 복사한 승인 파일", "");
    for (const transfer of record.transfers) {
      lines.push(literal([
        new Date(transfer.at).toISOString(), transfer.candidateId ? name(transfer.candidateId) : "전송 당시 시안 ID 미기록",
        "Unity 프로젝트 · " + projectLabel(transfer.workdir),
        "Unity 상대 경로 · " + transfer.imagePath, "이미지 SHA-256 · " + transfer.sha256,
        ...(transfer.meshPath ? ["OBJ 상대 경로 · " + transfer.meshPath, "OBJ SHA-256 · " + (transfer.meshSha256 || "미기록")] : []),
        "확인 범위 · " + transferLoadingSummary(record, transfer),
      ]), "");
    }
  }
  if (record.unitySettings?.length) {
    lines.push("## Unity에서 확인한 이미지 크기", "");
    for (const check of record.unitySettings) {
      const image = record.candidates.find(candidate => candidate.raster.sha256 === check.sha256);
      lines.push(literal([new Date(check.at).toISOString(), "Unity 프로젝트 · " + projectLabel(check.workdir), check.imagePath,
        "확인 파일과 해시가 같은 시안 · " + (image ? name(image.id) : "대장에서 찾을 수 없음"),
        "이미지 SHA-256 · " + check.sha256,
        unitySizeSummary(check), check.observed.spriteLoaded ? "Sprite 로딩 확인" : "Texture 로딩 확인",
        "확인 범위 · 설정 적용 당시 에디터 로딩"]), "");
    }
  }
  const prefabActions = new Map([
    ["unity_prefab_selected", "대상 프리팹 선택"], ["unity_prefab_prepared", "교체 준비 · 기존 메시 기록"],
    ["unity_prefab_applied", "승인 OBJ 적용 기록"], ["unity_prefab_restored", "이전 메시 원복 기록"],
  ]);
  const prefabEvents = record.history.filter(event => prefabActions.has(event.action));
  if (prefabEvents.length) lines.push("## Unity 프리팹 변경 이력", "");
  for (const event of prefabEvents) {
    const applied = event.action === "unity_prefab_applied";
    const finished = applied || event.action === "unity_prefab_restored";
    const expectedRef = applied ? event.next : event.original;
    const expectedHash = applied ? event.appliedHash : event.prefabHash;
    const proof = event.verification;
    const verified = proof?.source === "unity-coplay" && /^[a-f0-9]{32}\/-?\d+$/.test(expectedRef ?? "") &&
      /^[a-f0-9]{64}$/.test(expectedHash ?? "") && proof.observed === expectedRef && proof.diskHash === expectedHash;
    lines.push(literal([
      new Date(event.at).toISOString() + " · " + prefabActions.get(event.action),
      ...(event.candidateId ? [name(event.candidateId)] : []),
      "프리팹 · " + (event.prefabPath || "미기록"),
      ...(event.meshHash ? ["승인 OBJ SHA-256 · " + event.meshHash] : []),
      ...(finished ? verified && proof ? [
        "Unity 메시 참조와 디스크 해시 대조 완료", "확인한 메시 · " + proof.observed, "프리팹 SHA-256 · " + proof.diskHash,
      ] : ["확인 근거 · " + (proof ? "기록 불일치 · 재검토 필요" : "실행 세부 증거 미기록")] : []),
    ]), "");
  }
  lines.push("## Windows 빌드에서 확인한 시안", "");
  if (!record.buildEvidence?.length) lines.push("등록된 Windows A/B 비교가 없습니다.", "");
  for (const evidence of record.buildEvidence ?? []) {
    const parent = record.candidates.find(image => image.id === evidence.candidateIds.B)?.retouch?.parentId;
    const reviews = (record.frameReviews ?? []).filter(review => review.evidenceId === evidence.id);
    const pending = reviews.filter(review => !review.resolution).length;
    lines.push(literal([
      "비교 기록 · " + evidence.id,
      ...(evidence.sceneLabel ? ["등록자가 입력한 캡처 장면 · " + evidence.sceneLabel] : []),
      "등록 시각 · " + new Date(evidence.at).toISOString(),
      "기준 A · " + name(evidence.candidateIds.A),
      "리터치 B · " + name(evidence.candidateIds.B),
      ...(parent && parent !== evidence.candidateIds.A ? ["리터치 작업의 시작 버전 · " + name(parent)] : []),
      "A 화면 SHA-256 · " + evidence.report.runs["Run-A"].screenshotSha256,
      "B 화면 SHA-256 · " + evidence.report.runs["Run-B"].screenshotSha256,
      "A 재실행 화면 SHA-256 · " + evidence.report.runs["Run-Restore-A"].screenshotSha256,
      `화면 검토 의견 · 대기 ${pending}건 · 처리 ${reviews.length - pending}건`,
    ]), "");
    for (const review of reviews) {
      const { resolution } = review;
      const followUp = resolution?.followUpEvidenceId;
      const position = [review.x, review.y].map(value => Math.round(value * 1000) / 10 + "%").join(", ");
      lines.push(literal([
        `${resolution ? "처리 완료" : "검토 대기"} · 빌드 ${review.variant} · ${name(evidence.candidateIds[review.variant])}`,
        "화면 위치 (가로, 세로) · " + position,
        "검토자 · " + review.author,
        "의견 · " + review.notes,
        ...(review.replySource ? [(review.replySource.invite ? "초대 " + review.replySource.invite.id + " · 답장을 가져온 사람 · " : "파일 답장을 가져온 사람 · ") + review.replySource.acceptedBy] : []),
        ...(resolution ? ["처리자 · " + resolution.author, "처리 근거 · " + resolution.notes,
          "후속 비교 기록 · " + (followUp || "미연결")] : []),
      ]), "");
    }
  }
  return lines.join("\n");
}
