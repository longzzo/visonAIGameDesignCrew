import { verificationPassed } from "../shared/goal-verification.mjs";
export const goalStatusLabels = { draft: "초안", approved: "승인 · 실행 대기", running: "실행 중", paused: "일시정지", interrupted: "복구 확인 필요", needs_review: "사용자 확인 대기", completed: "완료 기록", canceled: "취소됨" };
const literal = value => String(value ?? "").replace(/[\r\n]+/g, " ").replace(/&/g, "&amp;").replace(/[\\`*_{}\[\]()#+.!|<>-]/g, "\\$&").replace(/:/g, "&#58;");
const date = value => Number.isFinite(value) && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : "기록 없음";

export function auditedProof(goal, attempt, audit) {
  if (!attempt || !audit || attempt.id !== audit.attemptId || attempt.taskId !== audit.taskId) return;
  const matches = goal.evidence.filter(proof => proof.source === "host" && proof.taskId === audit.taskId
    && proof.attemptId === attempt.id && attempt.evidenceIds.includes(proof.id)
    && (audit.evidenceId === undefined
      ? proof.finishedAt <= audit.checkedAt && proof.revision === audit.workspaceRevision
      : proof.id === audit.evidenceId));
  if (matches.length === 1) return matches[0];
}

export function goalTaskProgress(goal) {
  const completed = goal.tasks.filter(task => task.status === "completed");
  const verified = completed.filter(task => {
    const attempt = goal.attempts.findLast(item => item.taskId === task.id);
    if (attempt?.status !== "passed") return false;
    const audit = goal.supervisor?.attemptId === attempt.id ? goal.supervisor : attempt.supervisor;
    if (audit?.status !== "passed" || audit.findings.length || audit.workspaceRevision !== attempt.afterRevision) return false;
    const proof = auditedProof(goal, attempt, audit);
    return proof?.accepted && task.evidenceIds?.includes(proof.id) && proof.finishedAt <= audit.checkedAt
      && Number.isFinite(attempt.appliedAt) && verificationPassed(proof, audit.workspaceRevision, attempt.appliedAt);
  });
  const total = goal.tasks.length;
  const count = n => n + "/" + total + "개 (" + Math.floor(n * 100 / total) + "%)";
  return { verifiedIds: verified.map(task => task.id), label: total
    ? "작업 완료 기록 " + count(completed.length) + " · 완료 당시 감독·테스트 확인 " + count(verified.length)
    : "작업 분할 후 진척도를 표시합니다." };
}

function contentChanges(attempt) {
  return (attempt.changedFiles || []).filter(file => typeof file.beforeHash !== "string" || file.beforeHash !== file.afterHash);
}
export function summarizeGoal(goal) {
  const files = [...new Set(goal.attempts.flatMap(attempt => contentChanges(attempt).map(file => file.path)))];
  return { id: goal.id, project: goal.project, revision: goal.revision, title: goal.plan.title, status: goal.status,
    updatedAt: goal.updatedAt, stopReason: goal.stopReason || null, tasks: goal.tasks.length,
    completedTasks: goal.tasks.filter(task => task.status === "completed").length, attempts: goal.attempts.length,
    changedFiles: files.length, evidence: goal.evidence.length, artifacts: goal.artifacts.length };
}

/** 저장된 기록을 읽기 좋게 정리한다. AI 호출·새 검증·파일 저장은 수행하지 않는다. */
export function buildGoalReport(goal) {
  const summary = summarizeGoal(goal);
  const output = [`# ${literal(goal.plan.title)} — 목표 결과 기록`, "",
    goalTaskProgress(goal).label, "",
    `- 프로젝트: ${literal(goal.project)}`, `- 목표: ${literal(goal.id)} / 기록 버전 ${goal.revision}`,
    `- 저장된 상태: ${goalStatusLabels[goal.status]}`, `- 마지막 갱신: ${date(goal.updatedAt)}`,
    `- 작업 ${summary.completedTasks}/${summary.tasks}개 · 구현 시도 ${summary.attempts}회 · 변경 파일 ${summary.changedFiles}개`, "",
    "이 보고서는 저장된 시점의 기록입니다. 현재 파일 재검사나 새 테스트를 실행한 결과가 아닙니다. AI 설명·파일 변경·호스트 검증·사용자 확인은 별도로 표시합니다.", "",
    "## 목표와 완료 조건", literal(goal.plan.objective), "", ...goal.plan.acceptanceCriteria.map(item => `- ${literal(item)}`), "",
    "## 실행 범위와 담당", `- 작업 폴더: ${literal(goal.plan.workdir)}`, ...goal.plan.scope.map(item => `- 수정 범위: ${literal(item)}`),
    ...(goal.plan.expectedFiles || []).map(item => "- 필수 산출물 " + literal(item)),
    ...(goal.plan.expectedTests || []).map(item => "- 필수 테스트 " + literal(item)),
    `- 계획: ${goal.plan.roles.planner} / 구현: ${goal.plan.roles.implementer} / 검토: ${goal.plan.roles.reviewer}`,
    `- 검토 방식: ${goal.plan.reviewMode === "staged-v1" ? "요구사항 확인 → 코드 품질 (시도당 최대 2회)" : "기본 통합 리뷰 (시도당 최대 1회)"}`,
    `- 검토 독립성: ${goal.plan.roles.implementer === goal.plan.roles.reviewer ? "같은 제공자 · 제공자 간 독립 검토 아님" : "다른 제공자 · 모델 독립성/정확성 보장 아님"}`,
    `- 한도: ${goal.plan.limits.maxAttempts}회 또는 ${goal.plan.limits.maxMinutes}분`, "",
    "## 중지·확인할 사항", literal(goal.stopReason || "별도 중지 사유 없음"), "",
    ...(goal.evidence.length ? [] : ["호스트 검증 증거가 없습니다. 저장된 상태나 AI의 완료 설명만으로 검증 통과를 판단하지 마세요.", ""]),
    "## 구독·실행 중단 이력", ""];
  for (const stop of goal.interruptions || []) output.push(`- ${date(stop.at)}: ${literal(stop.label)} / ${literal(stop.provider || "호스트")} / 단계 ${literal(stop.stage)} / ${stop.outcome === "unknown" ? "결과 불명" : stop.outcome === "not_sent" ? "입력 전송 전 중단" : "실패 응답 확인"}`,
    `  - 안내: ${literal(stop.nextAction)}`);
  const supervisor = goal.supervisor || null;
  const states = { unverified: "근거 미확인", stale: "이전 버전·시점", contradicted: "기록과 불일치" };
  const formatFinding = finding => "- " + states[finding.state] + " · " + literal(finding.subject) + " · " + literal(finding.detail);
  output.push("", "## 감독 증거 대조", "");
  if (supervisor) {
    output.push(supervisor.status === "passed" ? "당시 호스트 증거 대조 통과" : "완료 보류",
      "- 검사 시점 " + date(supervisor.checkedAt), "- 파일 버전 " + literal(supervisor.workspaceRevision),
      "- 작업 " + literal(supervisor.taskId) + " / 시도 " + literal(supervisor.attemptId));
    if (supervisor.evidenceId) output.push("- 대조한 호스트 증거 ID " + literal(supervisor.evidenceId));
    output.push(...supervisor.findings.map(formatFinding));
  } else output.push("저장된 감독 판정이 없습니다.");
  output.push("", "## 작업별 실행·검증 기록", "");
  for (const task of goal.tasks) {
    output.push(`### ${literal(task.title)}`, `저장된 작업 상태: ${task.status === "completed" ? "완료" : task.status === "running" ? "실행 중" : "대기"}`, "");
    for (const attempt of goal.attempts.filter(item => item.taskId === task.id)) {
      output.push(`#### 시도 ${literal(attempt.id)}`, `- 구현 제공자: ${attempt.provider}`, `- 시작: ${date(attempt.startedAt)} / 종료: ${date(attempt.finishedAt)}`,
        `- 변경 전 버전: ${literal(attempt.beforeRevision)} / 변경 후 버전: ${literal(attempt.afterRevision || "기록 없음")}`);
      if (attempt.afterRevision && Array.isArray(attempt.changedFiles) && !contentChanges(attempt).length)
        output.push("- 호스트 적용 결과 · 파일 내용 변경 없음");
      if (attempt.status === "interrupted" && !attempt.afterRevision && contentChanges(attempt).length)
        output.push("- 중단 전 호스트가 기록한 변경입니다. 최종 파일 버전은 확정되지 않았습니다.");
      for (const file of contentChanges(attempt)) output.push(`- 변경 파일: ${literal(file.path)}`);
      if (attempt.error) output.push(`- 실행 오류: ${literal(attempt.error)}`);
      if (attempt.supervisor && attempt.id !== supervisor?.attemptId) {
        output.push("- 당시 감독 대조 " + (attempt.supervisor.status === "passed" ? "통과" : "보류"), ...attempt.supervisor.findings.map(formatFinding));
      }
      const proofs = goal.evidence.filter(item => item.attemptId === attempt.id && item.taskId === task.id);
      if (!proofs.length) output.push("- 호스트 검증: 증거 없음");
      for (const proof of proofs) {
        output.push(`- 호스트 증거 ${literal(proof.id)}: ${proof.accepted ? "당시 실행기에서 수용" : "미수용·검증 미완료"}`,
        `  - 검사 시점: ${date(proof.finishedAt)} / 파일 버전: ${literal(proof.revision)}`,
        `  - 검사 결과: ${literal(proof.status)} / 컴파일: ${literal(proof.compileStatus)} / 총 ${proof.tests?.total ?? "미확인"}, 통과 ${proof.tests?.passed ?? "미확인"}, 실패 ${proof.tests?.failed ?? "미확인"}, 건너뜀 ${proof.tests?.skipped ?? "미확인"}`,
        `  - 요약: ${literal(proof.summary)}`);
        const audit = supervisor?.evidenceId === proof.id ? supervisor : attempt.supervisor;
        if (proof.adapter !== "unity-coplay") continue;
        if (audit?.evidenceId === proof.id && audit.status === "hold") {
          output.push("  - 모드별 결과는 감독 보류 사유와 Unity 원본 로그를 확인하세요.");
        } else if (Array.isArray(proof.modeResults) && proof.modeResults.length &&
          proof.modeResults.every(mode => mode && typeof mode.mode === "string" &&
            [mode.total, mode.passed, mode.failed, mode.skipped].every(value => Number.isSafeInteger(value) && value >= 0) &&
            Array.isArray(mode.requiredCases) && mode.requiredCases.every(row => typeof row?.name === "string" && typeof row.state === "string"))) {
          for (const mode of proof.modeResults) {
            output.push(`  - ${literal(mode.mode)} · 총 ${mode.total}건 · 통과 ${mode.passed}건 · 실패 ${mode.failed}건 · 건너뜀 ${mode.skipped}건`);
            for (const row of mode.requiredCases) output.push(`    - 필수 테스트 · ${literal(row.name)} · ${literal(row.state)}`);
          }
        } else {
          output.push("  - 모드별 요약 미기록 · 개별 결과는 Unity 원본 로그에서 확인하세요.");
        }
      }
      output.push(`- AI 리뷰 의견: ${literal(attempt.review?.summary || "기록 없음")} (호스트 테스트와 별도)`, "");
      const review = attempt.review;
      if (review?.protocol === "staged-v1") {
        output.push(`- 두 단계 검토 버전: ${literal(review.binding?.workspaceRevision)} / 호스트 실행: ${literal(review.binding?.runId)}`,
          "- 아래 조건별 판단은 AI 의견입니다. 호스트는 참조 존재·버전을 확인하며 의미상 충족을 자동 증명하지 않습니다.");
        for (const row of review.requirements?.criteria || []) {
          output.push(`- 조건 ${row.criterion + 1}: ${literal(goal.plan.acceptanceCriteria[row.criterion])} / ${row.status === "met" ? "충족 의견" : row.status === "unmet" ? "미충족" : "미확인"} — ${literal(row.reason)}`);
          for (const file of row.files) output.push(`  - 파일: ${literal(file.path)} / SHA-256 ${literal(file.sha256)}`);
          for (const runId of row.testRunIds) output.push(`  - 테스트 참조: ${literal(runId)}`);
        }
        output.push(`- 코드 품질: ${review.quality?.status === "passed" ? "통과 의견" : review.quality?.status === "failed" ? "수정 필요" : "미실행"} — ${literal(review.quality?.summary || "기록 없음")}`);
        for (const finding of review.quality?.findings || []) output.push(`  - ${finding.severity === "blocking" ? "차단 지적" : "참고 의견"}: ${literal(finding.reason)} / ${finding.files.map(file => literal(file.path)).join(", ")}`);
        output.push("");
      }
    }
  }
  output.push("## 사용자 확인과 실행 화면", "");
  if (!goal.userReviews?.length) output.push("사용자 최종 확인 기록 없음.");
  for (const review of goal.userReviews || []) output.push(`- ${date(review.at)}: ${review.decision === "accept" ? "승인" : "수정 요청"} — ${literal(review.notes)} / 파일 버전 ${literal(review.workspaceRevision)}`);
  for (const visual of goal.visualEvidence || []) output.push(`- 실행 화면: ${literal(visual.id)} / ${date(visual.capturedAt)} / SHA-256 ${literal(visual.sha256)}`);
  output.push("", "## 산출물 위치", "");
  if (!goal.artifacts.length) output.push("등록된 산출물 없음.");
  for (const artifact of goal.artifacts) output.push(`- ${literal(artifact.kind)}: ${literal(artifact.relativePath)} / ID ${literal(artifact.id)}`);
  output.push("", "원본 JSON·실행 화면은 Vision Engine의 해당 목표 결과에서 엽니다. 이 보고서 다운로드는 외부 공유·AI 전송을 수행하지 않습니다.", "");
  return { summary, supervisor, filename: `${goal.id}-r${goal.revision}-report.md`, markdown: output.join("\n") };
}
