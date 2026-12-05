import type { GoalRecord } from "../../server/goal-store.mjs";
import { auditedProof } from "../../server/goal-report.mjs";

type Supervisor = NonNullable<GoalRecord["supervisor"]>;
type Artifact = GoalRecord["artifacts"][number];

export function supervisorVerdict(audit?: Supervisor | null) {
  if (!audit) return "감독 기록 없음";
  return audit.status === "passed" ? "감독 검사 통과" : "완료 보류";
}

const findingLabels = { unverified: "확인 필요", stale: "이전 버전", contradicted: "증거 불일치" };
const issueLabels: Record<string, string> = {
  deliverable_missing: "필수 결과 파일 누락",
  suite_missing: "테스트 모드 실행 근거 없음",
  test_missing: "지정한 테스트 실행 근거 없음",
  test_not_passed: "테스트 통과 미확인",
  unity_transcript_unverified: "Unity 모드별 작업과 원본 응답 대조 필요",
  unity_scope_unverified: "Unity 전체 검사 범위 확인 필요",
  unity_adapter_unverified: "Unity 검증 어댑터 미확인",
  unity_response_time: "모드별 테스트 응답 시각 불일치",
  unity_job_time: "Unity 작업 시각과 검증 구간 불일치",
  proof_failed: "호스트 테스트 실패",
  artifact_missing: "원본 기록 누락",
  artifact_hash: "실행 당시와 원본 기록의 파일 지문 불일치",
  artifact_hash_missing: "실행 당시 원본 파일 지문 미기록",
  test_count_claim_conflict: "보고한 통과 건수와 호스트 집계 불일치",
  all_tests_claim_conflict: "전체 통과 주장과 호스트 집계 불일치",
  file_disappeared: "검증 후 파일 누락",
  file_appeared: "검증 후 파일 추가",
  file_hash_changed: "검증 후 파일 수정",
  proof_stale: "현재 파일 버전의 테스트 필요",
};
const testLabels = { passed: "통과", failed: "실패", not_run: "미실행" };

export function GoalSupervisorEvidence({ goal, audit, onOpenArtifact, busy }: {
  goal: Pick<GoalRecord, "tasks" | "attempts" | "evidence" | "artifacts">;
  audit: Supervisor | null | undefined;
  onOpenArtifact: (artifact: Artifact) => void;
  busy: boolean;
}) {
  if (!audit) return <section aria-label="감독 검증 근거">
    <h4>감독 검증 근거</h4>
    <p>{supervisorVerdict(audit)} · 이 목표에는 호스트가 저장한 감독 판정이 없습니다.</p>
  </section>;

  const sameAttempt = (entry: { taskId: string; attemptId: string }) =>
    entry.taskId === audit.taskId && entry.attemptId === audit.attemptId;
  const task = goal.tasks.find(item => item.id === audit.taskId);
  const attempt = goal.attempts.find(item => item.taskId === audit.taskId && item.id === audit.attemptId);
  const proof = auditedProof(goal, attempt, audit);
  const artifacts = goal.artifacts.filter(item => sameAttempt(item) && attempt?.artifactIds.includes(item.id)
    && item.createdAt <= audit.checkedAt && (item.kind === "change_journal" || (item.kind === "unity_test_log" && proof &&
      item.relativePath.endsWith("/" + audit.attemptId + "/unity-" + proof.runId + ".json"))));
  return <section aria-label="감독 검증 근거">
    <h4>감독 검증 근거</h4>
    <p><strong>{supervisorVerdict(audit)}</strong> · {new Date(audit.checkedAt).toLocaleString("ko-KR")}</p>
    <p>검사한 작업 {task?.title || audit.taskId} · 시도 <code>{audit.attemptId}</code></p>
    {audit.findings.length > 0 && <ul>{audit.findings.map((finding, index) =>
      <li key={index}><strong>{issueLabels[finding.code] || findingLabels[finding.state]}</strong> · {finding.subject}<br />{finding.detail}</li>
    )}</ul>}
    <details>
      <summary>파일 버전과 호스트 테스트 근거 보기</summary>
      <p>검사한 파일 버전 <code>{audit.workspaceRevision || "기록 없음"}</code></p>
      {proof ? <div>
        {audit.evidenceId === undefined && <p>이전 형식의 판정입니다. 검사 시각과 파일 버전이 맞는 호스트 기록이 한 건 있습니다.</p>}
        <p>테스트 {testLabels[proof.status]} · 실행 ID <code>{proof.runId}</code><br />
          통과 {proof.tests.passed}개 · 실패 {proof.tests.failed}개 · 건너뜀 {proof.tests.skipped}개</p>
        {proof.status === "passed" && (!proof.accepted || proof.revision !== audit.workspaceRevision) &&
          <p>이 통과 결과는 감독이 검사한 파일 버전의 완료 근거로 사용할 수 없습니다.</p>}
        <p>{proof.summary}<br />테스트한 파일 버전 <code>{proof.revision}</code></p>
      </div> : <p>감독이 이 판정에서 확인한 호스트 테스트 기록을 특정할 수 없습니다.</p>}
      {artifacts.map(item => <button type="button" className="btn small" key={item.id} disabled={busy}
        onClick={() => onOpenArtifact(item)}>{item.kind === "unity_test_log" ? "Unity 테스트 원본 열기" : "파일 변경 일지 열기"}</button>)}
    </details>
  </section>;
}
