import { verificationPassed } from "../shared/goal-verification.mjs";
export { verificationPassed };
import { isDeepStrictEqual } from "node:util";
import { unityPayload, testCases, matchesTestMode } from "./unity-protocol.mjs";
import fs from "node:fs";
import path from "node:path";
import { goalAttemptDirectory } from "./goal-store.mjs";
import { digest } from "./goal-workspace.mjs";

const modes = ["EditMode", "PlayMode"];

export function reviewModeResults(suites, expectedTests) {
  const expected = new Set(expectedTests || []);
  return suites.map(suite => ({
    mode: suite.mode, total: suite.summary.total, passed: suite.summary.passed,
    failed: suite.summary.failed, skipped: suite.summary.skipped,
    requiredCases: [...new Map((suite.cases ?? []).filter(row => expected.has(row.name))
      .map(row => [JSON.stringify([row.name, row.state]), row])).values()],
  }));
}

export function testClaims(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100 || value.some(name => typeof name !== "string" || !name.trim() || name.length > 500 || /[\r\n\0]/.test(name))) {
    throw new Error("통과를 주장한 테스트 이름의 형식이 올바르지 않습니다.");
  }
  return [...new Set(value.map(name => name.trim()))];
}

function readArtifact(goal, attempt, kind, filename, finding) {
  const reference = goal.artifacts.find(item => item.kind === kind && item.taskId === attempt.taskId && item.attemptId === attempt.id
    && attempt.artifactIds.includes(item.id) && item.relativePath === [goal.id, attempt.id, filename].join("/"));
  if (!/^[a-z0-9][a-z0-9_.-]{0,150}\.json$/i.test(filename) || !reference) {
    finding("unverified", "artifact_missing", filename, "이 작업·시도에 연결된 호스트 산출물 기록이 없습니다.");
    return null;
  }
  if (!/^[a-f0-9]{64}$/.test(reference.sha256 ?? "")) {
    finding("unverified", "artifact_hash_missing", filename, "원본 대조에 필요한 호스트 SHA-256 기록이 없습니다.");
    return null;
  }
  try {
    const target = path.join(goalAttemptDirectory(goal.project, goal.id, attempt.id), filename);
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 64 * 1024 * 1024) throw new Error();
    const bytes = fs.readFileSync(target);
    if (digest(bytes) !== reference.sha256) {
      finding("contradicted", "artifact_hash", filename, "호스트가 기록한 SHA-256과 보존된 파일 내용이 다릅니다.");
      return null;
    }
    const record = JSON.parse(bytes);
    if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error();
    return record;
  } catch {
    finding("unverified", "artifact_unreadable", filename, "원본 파일을 읽어 유효한 호스트 기록인지 확인할 수 없습니다.");
    return null;
  }
}

// 세부 명단이 일부만 제공돼도 각 상태의 관측 수는 집계보다 많을 수 없다.
export function unityCaseCountsAgree(suite) {
  const counts = { passed: 0, failed: 0, skipped: 0 };
  const cases = suite.cases ?? [];
  const summary = suite.summary;
  if (!summary || !["total", "passed", "failed", "skipped"].every(key => Number.isSafeInteger(summary[key]) && summary[key] >= 0)
    || summary.total !== summary.passed + summary.failed + summary.skipped || !Array.isArray(cases)
    || cases.length > summary.total || (suite.exhaustive === true && cases.length !== summary.total)) return false;
  for (const row of cases) {
    const state = row?.state;
    if (state === "Passed") counts.passed++;
    else if (typeof state === "string" && /^Failed(?:\(|$)/.test(state)) counts.failed++;
    else if (["Skipped", "Inconclusive", "Ignored", "Explicit"].includes(state)) counts.skipped++;
    else return false;
  }
  return Object.entries(counts).every(([key, value]) => value <= suite.summary[key]);
}

// 호스트가 보관한 호출 순서에서 각 실행의 시작과 마지막 응답을 다시 찾는다.
function transcriptMatches(log, jobs, finding) {
  const jobById = new Map(jobs.filter(job => job.server === "unity-coplay" && job.attemptId === log.attemptId)
    .map(job => [job.jobId, job]));
  const raw = log.raw;
  if (!Array.isArray(raw) || raw[0]?.tool !== "refresh_unity") return false;
  if (log.transcriptVersion !== undefined && log.transcriptVersion !== 2) return false;
  const withRequests = log.transcriptVersion === 2;
  if (withRequests && (raw[0].args?.compile !== "request" || raw[0].args?.scope !== "scripts" || raw[0].args?.wait_for_ready !== true)) return false;
  let previousAt = log.startedAt;
  for (const entry of raw) {
    if (!Number.isSafeInteger(entry?.at) || entry.at < previousAt || entry.at > log.finishedAt) return false;
    previousAt = entry.at;
  }
  let cursor = 1;
  try {
    unityPayload(raw[0].result);
    for (const suite of log.suites) {
      const start = raw[cursor++];
      if (start?.tool !== "run_tests") return false;
      // 전체 모드 실행에 사용하는 인자만 인정한다. 구형 로그도 필터 부재를 추정하지 않는다.
      if (start.args?.mode !== suite.mode || !start.args ||
          Object.keys(start.args).some(key => !["mode", "include_failed_tests", "init_timeout"].includes(key))) {
        finding("unverified", "unity_scope_unverified", suite.mode,
          "테스트 실행 요청이 누락됐거나 모드·필터 설정이 전체 검사와 다릅니다. 선택한 모드를 필터 없이 다시 실행하세요.");
        return false;
      }
      const job = jobById.get(suite.jobId);
      if (!job) return false;
      if (start.at < job.startedAt) {
        finding("contradicted", "unity_response_time", suite.mode, "작업 시작 응답이 해당 모드의 호스트 작업 시작 기록보다 이릅니다.");
        return false;
      }
      const started = unityPayload(start.result);
      if (started?.job_id !== suite.jobId || !matchesTestMode(started, suite.mode)) return false;
      let poll;
      do {
        const entry = raw[cursor++];
        if (entry?.tool !== "get_test_job" || (withRequests && (entry.args?.job_id !== suite.jobId || entry.args?.include_details !== true))) return false;
        if (entry.at > job.updatedAt) {
          finding("contradicted", "unity_response_time", suite.mode, "테스트 조회 응답이 해당 모드의 호스트 작업 종료 기록보다 늦습니다.");
          return false;
        }
        poll = unityPayload(entry.result);
        if (poll?.job_id !== suite.jobId || typeof poll.status !== "string" || !matchesTestMode(poll, suite.mode)) return false;
      } while (!["completed", "succeeded", "failed", "canceled"].includes(poll.status));
      const result = poll.result;
      if (poll.status !== suite.status || !result || !matchesTestMode(result, suite.mode)
        || !isDeepStrictEqual(result.summary, suite.summary) || !isDeepStrictEqual(testCases(result), suite.cases)) return false;
    }
    return cursor === raw.length;
  } catch { return false; }
}

function checkTests(names, suites, exhaustiveRun, completeModes, finding) {
  for (const name of names) {
    if (modes.includes(name)) {
      const matching = suites.filter(item => item.mode === name);
      if (!matching.length) finding(completeModes ? "contradicted" : "unverified", "suite_missing", name,
        completeModes ? "호스트가 끝낸 모드 목록에 이 모드가 없습니다." : "현재 시도에서 이 테스트 모드의 실행 증거가 없습니다.");
      else if (matching.some(suite => !["succeeded", "completed"].includes(suite.status) || !suite.summary?.passed || suite.summary.failed > 0 || suite.summary.resultState !== "Passed")) {
        finding("contradicted", "suite_not_passed", name, "호스트 결과에서 이 모드의 통과를 확인하지 못했습니다.");
      }
      continue;
    }
    const results = suites.flatMap(suite => (suite.cases || [])
      .filter(item => item.name === name)
      .map(item => ({ mode: suite.mode, state: item.state })));
    if (results.some(item => item.state !== "Passed")) {
      const outcomes = [...new Set(results.map(item => item.mode + " · " + item.state))];
      finding("contradicted", "test_not_passed", name, "호스트 기록에서 모든 실행의 통과를 확인하지 못했습니다. " + outcomes.join(" / "));
    } else if (!results.length) {
      finding(exhaustiveRun ? "contradicted" : "unverified", "test_missing", name,
        exhaustiveRun ? "현재 시도의 전체 테스트 명단에 이 이름이 없습니다." : "이름이 일치하는 개별 테스트 기록이 없습니다. 집계만으로 통과를 판정할 수 없습니다.");
    }
  }
}

/** 승인된 파일 목록과 현재 시도의 호스트 원본을 대조한다. 외부 도구나 AI를 실행하지 않는다. */
export function auditGoalAttempt(goal, attempt, snapshot, { final = false, review = attempt.review } = {}) {
  const findings = [];
  const finding = (state, code, subject, detail) => findings.push({ state, code, subject, detail });
  const fileKey = name => process.platform === "win32" ? name.toLowerCase() : name;
  const files = new Map(snapshot.files.map(file => [fileKey(file.path), file.sha256]));
  if (snapshot.revision !== attempt.afterRevision) finding("stale", "workspace_changed", attempt.id, "호스트 검증 대상과 현재 파일 버전이 다릅니다.");
  if (final) for (const name of goal.plan.expectedFiles || []) {
    if (!files.has(fileKey(name))) finding("contradicted", "deliverable_missing", name, "승인 계획에 지정한 파일이 현재 작업 범위의 스냅샷에 없습니다.");
  }
  const journal = readArtifact(goal, attempt, "change_journal", "changes.json", finding);
  if (journal) {
    if (journal.status !== "applied" || journal.beforeRevision !== attempt.beforeRevision || journal.afterRevision !== attempt.afterRevision
      || !Array.isArray(journal.changes) || JSON.stringify(journal.changes) !== JSON.stringify(attempt.changedFiles)) {
      finding("contradicted", "journal_mismatch", "changes.json", "변경 일지의 파일·버전이 이 시도의 적용 기록과 다릅니다.");
    } else if (journal.afterFiles !== undefined && (!Array.isArray(journal.afterFiles) ||
        journal.afterFiles.some(item => typeof item?.path !== "string" || !/^[a-f0-9]{64}$/.test(item.sha256)) ||
        digest(JSON.stringify(journal.afterFiles.map(item => [item.path, item.sha256]))) !== journal.afterRevision)) {
      finding("contradicted", "journal_manifest_mismatch", "changes.json", "호스트의 승인 범위 파일 목록과 검증 대상 버전이 일치하지 않습니다.");
    } else {
      const hasManifest = Array.isArray(journal.afterFiles);
      const recorded = hasManifest ? journal.afterFiles : journal.changes.map(change => ({ path: change.path, sha256: change.afterHash }));
      const known = new Set();
      let count = 0;
      const difference = (code, subject, detail) => {
        if (++count <= 30) finding("stale", code, subject, detail);
      };
      for (const item of recorded) {
        const key = fileKey(item.path);
        known.add(key);
        if (!files.has(key)) difference("file_disappeared", item.path, "검증 대상이던 파일이 현재 승인 범위에서 사라졌습니다.");
        else if (files.get(key) !== item.sha256) difference("file_hash_changed", item.path, "호스트가 기록한 파일과 현재 파일의 SHA-256이 다릅니다.");
      }
      if (hasManifest) for (const item of snapshot.files) {
        if (!known.has(fileKey(item.path))) difference("file_appeared", item.path, "이번 시도의 파일 목록에 없던 파일이 승인 범위에 추가되었습니다.");
      }
      if (count > 30) finding("stale", "file_list_truncated", "승인 범위", `차이가 있는 파일 ${count}개 중 처음 30개를 표시합니다.`);
    }
  }
  for (const row of [...(review?.requirements?.criteria || []), ...(review?.quality?.findings || [])]) for (const file of row.files || []) {
    if (files.get(fileKey(file.path)) !== file.sha256) finding("stale", "review_file_changed", file.path, "AI 검토가 인용한 파일과 현재 파일 해시가 다릅니다.");
  }
  const proof = goal.evidence.find(item => item.id === attempt.evidenceIds.at(-1) && item.attemptId === attempt.id && item.taskId === attempt.taskId);
  const claimed = new Set([attempt.claimedTests, review?.claimedTests, review?.requirements?.claimedTests, review?.quality?.claimedTests].flatMap(testClaims));
  // 이전 리뷰 양식도 모드·정규 테스트 이름에 직접 연결된 통과 진술을 확인한다.
  const prose = [review?.summary, review?.requirements?.summary, ...(review?.requirements?.criteria || []).map(row => row.reason),
    review?.quality?.summary, ...(review?.quality?.findings || []).map(row => row.reason)].filter(Boolean).join("\n");
  const assertion = /\b(EditMode|PlayMode|(?:[A-Z_]\w*\.)+[A-Z_]\w*)[`'"]?\s*(?:테스트(?:를|가|는)?|tests?)?\s*(?:통과함|통과했|통과(?=\s*(?:[.!,:;]|$))|passed\b)/gim;
  for (const match of prose.matchAll(assertion)) {
    claimed.add(modes.find(mode => mode.toLowerCase() === match[1].toLowerCase()) || match[1]);
  }
  const required = new Set(claimed);
  if (final) for (const name of [...(goal.plan.expectedTests || []), ...goal.plan.testPlan.filter(entry => modes.includes(entry))]) required.add(name);
  let suites = [], exhaustive = false, completeModes = false;
  if (!proof || proof.source !== "host" || proof.kind !== "tests" || !proof.runId) {
    finding("unverified", "proof_missing", attempt.id, "이 작업·시도의 호스트 테스트 실행 ID가 없습니다.");
  } else if (proof.revision !== snapshot.revision || proof.startedAt < attempt.appliedAt) {
    finding("stale", "proof_stale", proof.runId, "다른 파일 버전 또는 변경 전 실행한 테스트입니다.");
  } else {
    const counts = proof.tests;
    // '전체 테스트 2/3 통과'의 분모는 전체 건수다. 특정 모드·과거 실행을 언급한 문장은 제외한다.
    const numberedClaim = /^[ \t]*(?:[-*][ \t]+)?전체[ \t]*테스트[ \t]+(\d+)(?:[ \t]*\/[ \t]*(\d+))?[ \t]*(?:개|건)?[ \t]*(?:모두[ \t]*)?통과(?:했습니다|했다|함)?[.!。]?[ \t]*$/gm;
    for (const match of prose.matchAll(numberedClaim)) {
      const passed = Number(match[1]), total = Number(match[2] ?? match[1]);
      if (Number.isSafeInteger(counts?.passed) && Number.isSafeInteger(counts?.total)
        && (passed !== counts.passed || total !== counts.total || (match[0].includes("모두") && counts.passed !== counts.total))) {
        finding("contradicted", "test_count_claim_conflict", proof.runId,
          "검토 문구 ‘" + match[0].trim() + "’와 호스트의 통과 " + counts.passed + "/" + counts.total + "건이 일치하지 않습니다.");
        break;
      }
    }
    // 범위가 명시되지 않은 독립된 전체 통과 진술만 전체 실행 집계와 대조한다.
    const claimsEveryTestPassed = /^\s*(?:[-*]\s+)?(?:모든\s*테스트(?:가)?\s*통과(?:했습니다|했다|함)?|전체\s*테스트\s*통과|테스트\s*전부\s*통과|all tests passed)[.!。]?\s*$/im.test(prose);
    if (claimsEveryTestPassed && (counts?.skipped > 0 || counts?.failed > 0 || counts?.total === 0)) {
      finding("contradicted", "all_tests_claim_conflict", proof.runId,
        `검토에 전체 테스트 통과라고 적혀 있지만 호스트 집계는 통과 ${counts.passed}건, 실패 ${counts.failed}건, 건너뜀 ${counts.skipped}건입니다.`);
    }
    let countDetail = "";
    if (counts?.total === 0 && counts.passed === 0 && counts.failed === 0 && counts.skipped === 0) {
      countDetail = " 호스트 집계에 테스트가 0개입니다. 테스트 탐색 경로와 필터를 확인하세요.";
    } else if (Number.isSafeInteger(counts?.total) && counts.total > 0 && counts.skipped === counts.total && counts.passed === 0 && counts.failed === 0) {
      countDetail = ` 테스트 ${counts.total}개가 모두 건너뛰어졌습니다. 실행 조건을 확인하세요.`;
    }
    if (goal.evidence.some(other => other.id !== proof.id && other.runId === proof.runId)) finding("unverified", "run_reused", proof.runId, "같은 실행 ID가 여러 검증에 사용되었습니다.");
    if (proof.status === "failed" || proof.tests?.failed > 0) finding("contradicted", "proof_failed", proof.runId, "현재 호스트 테스트가 실패했습니다.");
    else if (!proof.accepted || proof.status !== "passed") finding("unverified", "proof_not_accepted", proof.runId, "호스트가 수용한 통과 결과가 없습니다." + countDetail);
    else if (!Number.isFinite(attempt.appliedAt) || !verificationPassed(proof, snapshot.revision, attempt.appliedAt)) {
      finding("unverified", "proof_invalid", proof.runId, "저장된 통과 표시를 현재 테스트의 시각·컴파일·집계로 확인할 수 없습니다." + countDetail);
    }
    const requiresUnity = !!goal.plan.unity || goal.artifacts.some(item => item.kind === "unity_test_log"
      && item.taskId === attempt.taskId && item.attemptId === attempt.id && attempt.artifactIds.includes(item.id));
    if (requiresUnity && proof.adapter !== "unity-coplay") {
      finding("unverified", "unity_adapter_unverified", proof.runId, "Unity 검사 대상이지만 실행한 검증기를 확인할 수 없습니다. 승인된 모드를 다시 검사하세요.");
    }
    if (requiresUnity || proof.adapter === "unity-coplay") {
      const log = readArtifact(goal, attempt, "unity_test_log", "unity-" + proof.runId + ".json", finding);
      const plannedModes = goal.plan.unity?.modes || modes;
      for (const mode of plannedModes) required.add(mode);
      if (log) {
        if (log.runId !== proof.runId || log.attemptId !== attempt.id || log.taskId !== attempt.taskId
          || log.revision !== proof.revision || log.startedAt !== proof.startedAt || log.finishedAt !== proof.finishedAt || log.status !== proof.status
          || JSON.stringify(log.tests) !== JSON.stringify(proof.tests) || !Array.isArray(log.suites)) {
          finding("contradicted", "log_mismatch", proof.runId, "Unity 원본 로그의 작업·실행·버전 또는 결과 집계가 다릅니다.");
        } else {
          if (proof.status === "passed" && !transcriptMatches(log, goal.externalJobs || [], finding)) finding("unverified", "unity_transcript_unverified", proof.runId,
            "Unity 원본 응답에서 각 모드의 작업 시작·종료, 집계와 개별 테스트 명단을 재확인할 수 없습니다.");
          suites = log.suites.filter(suite => {
            if (!suite || typeof suite.jobId !== "string" || !suite.jobId) return false;
            const jobs = (goal.externalJobs || []).filter(job => job.server === "unity-coplay" && job.jobId === suite.jobId);
            if (jobs.length !== 1) return false;
            const job = jobs[0];
            if (job.attemptId !== attempt.id || job.mode !== suite.mode || job.status !== suite.status) return false;
            if (!Number.isSafeInteger(job.startedAt) || !Number.isSafeInteger(job.updatedAt) ||
              job.startedAt < proof.startedAt || job.updatedAt < job.startedAt || job.updatedAt > proof.finishedAt) {
              finding("unverified", "unity_job_time", suite.mode, "Unity 작업의 시작·종료 시각을 이번 호스트 검증 구간과 대조할 수 없습니다.");
              return false;
            }
            return true;
          });
          for (const suite of suites) if (!unityCaseCountsAgree(suite)) finding("contradicted", "case_counts_conflict", suite.mode, "개별 테스트 상태와 모드 집계를 대조해 통과를 확인할 수 없습니다.");
          if ((proof.modeResults !== undefined || log.modeResults !== undefined) &&
            (!isDeepStrictEqual(proof.modeResults, log.modeResults) ||
              (suites.every(unityCaseCountsAgree) && !isDeepStrictEqual(proof.modeResults, reviewModeResults(suites, goal.plan.expectedTests))))) {
            finding("contradicted", "review_modes_conflict", proof.runId, "AI 검토용 모드별 집계 또는 필수 테스트 명단이 보존된 Unity 실행 기록과 다릅니다.");
          }
          if (proof.status === "passed") {
            const totalsMatch = ["total", "passed", "failed", "skipped"].every(key =>
              suites.reduce((sum, suite) => sum + suite.summary?.[key], 0) === proof.tests?.[key]);
            if (!totalsMatch) finding("contradicted", "suite_totals_conflict", proof.runId, "고유한 호스트 작업에 연결된 모드별 합계와 전체 테스트 집계가 다릅니다.");
          }
          completeModes = plannedModes.every(mode => suites.filter(suite => suite.mode === mode).length === 1)
            && suites.length === plannedModes.length && suites.length === log.suites.length;
          if (proof.status === "passed" && !completeModes) finding("unverified", "mode_jobs_missing", proof.runId, "선택한 Unity 모드 모두의 고유한 호스트 작업 기록을 확인할 수 없습니다.");
          exhaustive = completeModes && suites.every(suite => suite.exhaustive === true);
        }
      }
    }
  }
  // 전체 합계로는 개별 모드의 통과 건수를 증명할 수 없다.
  const modeCountClaim = /^[ \t]*(?:[-*][ \t]+)?(EditMode|PlayMode)[ \t]+(?:전체[ \t]*)?테스트[ \t]+(\d+)(?:[ \t]*\/[ \t]*(\d+))?[ \t]*(?:개|건)?[ \t]*(?:모두[ \t]*)?통과(?:했습니다|했다|함)?[.!。]?[ \t]*$/gim;
  for (const match of prose.matchAll(modeCountClaim)) {
    const mode = modes.find(name => name.toLowerCase() === match[1].toLowerCase());
    const matching = suites.filter(suite => suite.mode === mode);
    if (!matching.length && completeModes) {
      finding("contradicted", "suite_missing", mode, "이번 실행에서 완료된 모드 목록에 해당 모드가 없습니다.");
      continue;
    }
    if (matching.length !== 1 || !unityCaseCountsAgree(matching[0])) {
      finding("unverified", "mode_count_unverified", mode, "이 모드의 테스트 건수를 대조할 고유한 호스트 집계가 없습니다.");
      continue;
    }
    const { passed, total } = matching[0].summary;
    if (Number(match[2]) !== passed || (match[3] !== undefined && Number(match[3]) !== total) ||
        ((match[0].includes("모두") || (match[0].includes("전체") && match[3] === undefined)) && passed !== total)) {
      finding("contradicted", "mode_count_claim_conflict", mode, "검토 문구와 모드별 호스트 집계가 다릅니다. 호스트 통과 " + passed + "/" + total + "건.");
    }
  }
  checkTests(required, suites, exhaustive, completeModes, finding);
  return { status: findings.length ? "hold" : "passed", checkedAt: Date.now(), workspaceRevision: snapshot.revision,
    taskId: attempt.taskId, attemptId: attempt.id, evidenceId: proof?.id ?? null, findings };
}
