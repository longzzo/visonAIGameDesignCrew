import { openSubscriptionLogin } from "../lib/allocation";
import setupPromptUrl from "../../../AI_SETUP_PROMPT.txt?url";
import { useEffect, useRef, useState } from "react";
import { registerModelKey, getModelsInfo, saveSubscriptionSettings } from "../lib/models";
import { downloadBackup, getBackupStatus, restoreBackup, type BackupStatus, type RestoreReceipt } from "../lib/backup";
import { uiConfirm } from "../lib/dialog";
import { ReleaseEvidenceViewer } from "./ReleaseEvidenceViewer";
import { UserKeyCenter } from "./UserKeyCenter";
import { useVE } from "../store";

/**
 * 첫 실행은 구독 로그인을 기본 추천한다. 로컬·API·원격 서버 연결은 선택 기능이다.
 * localStorage "ve-onboarded"로 한 번만 뜬다.
 */
const DONE_KEY = "ve-onboarded";

export function markOnboarded() {
  try {
    localStorage.setItem(DONE_KEY, "1");
  } catch {
    /* noop */
  }
}
export function needsOnboarding(): boolean {
  try {
    return localStorage.getItem(DONE_KEY) !== "1";
  } catch {
    return false;
  }
}

type Path = null | "connect" | "custom" | "pc" | "keys";
type Provider = "ollama" | "nvidia" | "github";
type Readiness = {
  gateway: { running: boolean; configured: boolean; agents: number; installed?: boolean; version?: string };
  ollama: { running: boolean; version?: string; models?: string[]; runningModels?: string[]; recommendedModel?: string; recommendedInstalled?: boolean };
  claude: { installed: boolean; authenticated: boolean; subscription: boolean; version?: string; detail: string; subscriptionType?: string };
  codex: { installed: boolean; authenticated: boolean; subscription: boolean; version?: string; detail: string; workdir: { dir: string; exists: boolean; writable: boolean; configured: boolean } };
  aiRuntime: "subscription" | "openclaw";
  data: { projects: number; root?: string; migration?: { source?: string } | null };
  desktop: boolean;
  studioVersion?: string;
};
type UpdateState = {
  status: string;
  version?: string;
  progress?: number;
  message: string;
  currentVersion: string;
  identity?: { id: string; game: boolean; memorial: boolean; source: { commit: string; dirty: boolean } | null } | null;
  backupReady?: boolean;
  backupName?: string;
};
function BuildInfo({ update }: { update: UpdateState }) {
  const [notice, setNotice] = useState("");
  const info = update.identity;
  if (!info) return <p>설치본 식별 정보 없음 · 버전 번호만으로 같은 빌드인지 알 수 없습니다.</p>;
  const source = info.source;
  const description = [
    "Vision Engine " + update.currentVersion, "빌드 ID · " + info.id,
    source ? "기준 커밋 · " + source.commit + (source.dirty ? " · 로컬 변경 있음" : " · Git 변경 없음") : "기준 커밋 확인 불가",
    "잔불지기 빌드 스크립트 · " + (info.game ? "포함" : "미포함"),
    "사무실 기념비 모델 · " + (info.memorial ? "포함" : "미포함 · 기본 장식"),
  ].join("\n");
  return <details>
    <summary>설치본 식별 정보 · {info.id.slice(0, 12)}</summary>
    <p>앱 화면·내장 서버·템플릿과 주요 데스크톱 코드의 빌드 당시 지문입니다. 외부 미리보기와 원격 서버는 별도로 확인하세요. 설치 파일 전체 해시, 코드 서명, 사용권도 별도입니다.</p>
    <textarea aria-label="설치본 식별 정보" className="knowledge-title w-full" readOnly rows={12} value={description} onFocus={event => event.target.select()} />
    <button type="button" className="btn" onClick={async () => {
      try { await navigator.clipboard.writeText(description); setNotice("설치본 정보를 복사했습니다."); }
      catch { setNotice("위의 정보를 클릭하고 Ctrl+C를 누르세요."); }
    }}>설치본 정보 복사</button>
    <span role="status">{notice}</span>
  </details>;
}
type SecretProtectionState = {
  ok: boolean;
  status: "checking" | "protected" | "clean" | "action-required" | "error" | "unavailable" | "not-configured";
  inspection?: { protectedCount: number; plaintextCount: number; unconfiguredCount: number };
  audit?: { plaintextCount: number; unresolvedRefCount: number; refCount: number } | null;
  error?: string;
};

export function Onboarding({ onClose, onLedger, initialPath = null }: { onClose: () => void; onLedger?: () => void; initialPath?: Path }) {
  const [path, setPath] = useState<Path>(initialPath);
  const [provider, setProvider] = useState<Provider>("ollama");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [ready, setReady] = useState<Readiness | null>(null);
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [backup, setBackup] = useState<BackupStatus | null>(null);
  const [restoredProjects, setRestoredProjects] = useState<RestoreReceipt["imported"]>([]);
  const projects = useVE(state => state.projects);
  const [secretProtection, setSecretProtection] = useState<SecretProtectionState | null>(null);
  const [secretAuditBusy, setSecretAuditBusy] = useState(false);
  const backupInput = useRef<HTMLInputElement>(null);

  const refreshBackupStatus = async () => {
    try { setBackup(await getBackupStatus()); }
    catch { setBackup(null); }
  };

  const refreshReadiness = async () => {
    try {
      const response = await fetch("/api/readiness", { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "준비 상태 확인 실패");
      setReady(body);
    } catch (error: any) {
      setMsg(`⚠️ ${String(error?.message || error)}`);
    }
  };

  const refreshUpdateState = async () => {
    const desktop = (window as any).veDesktop;
    if (!desktop?.getUpdateState) return;
    try { setUpdate(await desktop.getUpdateState()); }
    catch { /* 웹 접속 모드에서는 데스크톱 업데이트 상태가 없다. */ }
  };

  const refreshSecretProtection = async () => {
    const desktop = (window as any).veDesktop;
    if (!desktop?.auditOpenClawSecrets) return;
    setSecretAuditBusy(true);
    setSecretProtection((current) => current || { ok: false, status: "checking" });
    try {
      setSecretProtection(await desktop.auditOpenClawSecrets());
    } catch (error: any) {
      setSecretProtection({ ok: false, status: "unavailable", error: String(error?.message || error) });
    } finally {
      setSecretAuditBusy(false);
    }
  };

  useEffect(() => {
    void refreshReadiness();
    void refreshBackupStatus();
    void refreshUpdateState();
  }, []);

  // 상태센터가 열린 동안 서비스는 5초, 업데이트 다운로드 진행률은 1초마다 자동 반영한다.
  useEffect(() => {
    if (path !== "pc") return undefined;
    void refreshReadiness();
    void refreshUpdateState();
    void refreshSecretProtection();
    const readinessTimer = window.setInterval(() => void refreshReadiness(), 5_000);
    const updateTimer = window.setInterval(() => void refreshUpdateState(), 1_000);
    return () => {
      window.clearInterval(readinessTimer);
      window.clearInterval(updateTimer);
    };
  }, [path]);

  const postReadiness = async (body: Record<string, string>) => {
    const response = await fetch("/api/readiness", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || "설정 실패");
    await refreshReadiness();
  };

  const chooseCodexWorkdir = async () => {
    setBusy(true); setMsg("");
    try {
      const desktop = (window as any).veDesktop;
      if (!desktop?.chooseDirectory) throw new Error("PC 앱에서만 폴더 선택 창을 열 수 있습니다.");
      const dir = await desktop.chooseDirectory("Codex가 코딩할 프로젝트 폴더 선택");
      if (dir) { await postReadiness({ action: "set-codex-workdir", dir }); setMsg("✅ Codex 작업 폴더를 저장했습니다."); }
    } catch (error: any) { setMsg(`⚠️ ${String(error?.message || error)}`); }
    finally { setBusy(false); }
  };

  const importExistingData = async () => {
    setBusy(true); setMsg("");
    try {
      const desktop = (window as any).veDesktop;
      if (!desktop?.chooseDirectory) throw new Error("PC 앱에서만 기존 폴더를 선택할 수 있습니다.");
      const source = await desktop.chooseDirectory("기존 Vision Engine 프로젝트 루트 선택");
      if (source) { await postReadiness({ action: "import-data", source }); setMsg("✅ 기존 프로젝트를 비파괴 방식으로 가져왔습니다."); }
    } catch (error: any) { setMsg(`⚠️ ${String(error?.message || error)}`); }
    finally { setBusy(false); }
  };

  const loginCodex = async () => setMsg(await openSubscriptionLogin("codex"));
  const loginClaude = async () => setMsg(await openSubscriptionLogin("claude"));

  const setAiRuntime = async (mode: "subscription" | "openclaw") => {
    setBusy(true); setMsg("");
    try {
      await postReadiness({ action: "set-ai-runtime", mode });
      setMsg(mode === "subscription"
        ? "✅ 구독 AI 모드로 전환했습니다. 목표의 기본 담당은 기획·검토 Codex, 구현 Claude입니다."
        : "✅ OpenClaw·로컬/API 제공자 모드로 전환했습니다.");
    } catch (error: any) { setMsg(`⚠️ ${String(error?.message || error)}`); }
    finally { setBusy(false); }
  };

  const testSubscription = async () => {
    setBusy(true); setMsg("구독 응답을 확인하는 중… (구독 사용량이 소모됩니다)");
    try {
      const response = await fetch("/api/agent", { method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(120_000), body: JSON.stringify({ agentId: "review", subscriptionCheck: true, message: "도구를 사용하거나 파일을 읽지 말고 '연결 확인 완료'라고만 답하세요." }) });
      const body = await response.json();
      if (!response.ok || !body.ok) throw new Error(body.error || "응답 확인 실패");
      const meta = body.run?.result?.meta?.agentMeta;
      setMsg(`✅ 실제 응답 수신 · ${meta?.engine || "실행 경로 확인 불가"} · ${meta?.fallback ? "대체 경로 사용" : "기본 경로 사용"}. 상세 내용은 사이드바 ‘모델 자동 배치 · 실제 실행’에서 확인하세요.`);
    } catch (error: any) { setMsg(`⚠️ ${String(error?.message || error)}`); }
    finally { setBusy(false); }
  };

  const startOpenClaw = async () => {
    try {
      const desktop = (window as any).veDesktop;
      if (desktop?.startOpenClaw) {
        const result = await desktop.startOpenClaw();
        if (result?.ok === false) throw new Error(result.error || "Gateway 시작 실패");
      }
      else await fetch("/api/health", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ restart: "gateway" }) });
      setMsg("OpenClaw Gateway 시작을 요청했습니다. 잠시 후 다시 확인하세요.");
      setTimeout(() => void refreshReadiness(), 2500);
    } catch (error: any) { setMsg(`⚠️ ${String(error?.message || error)}`); }
  };

  const onboardOpenClaw = async () => {
    const desktop = (window as any).veDesktop;
    if (!desktop?.openclawOnboard) { setMsg("⚠️ PC 앱에서 실행하거나 터미널에서 `openclaw onboard`를 실행하세요."); return; }
    const result = await desktop.openclawOnboard();
    setMsg(result?.ok ? "OpenClaw 온보딩 창을 열었습니다. 완료 후 Gateway 시작을 누르세요." : `⚠️ ${result?.error || "온보딩 창을 열지 못했습니다."}`);
  };

  const configureOpenClawSecrets = async () => {
    const desktop = (window as any).veDesktop;
    if (!desktop?.openclawSecrets) { setMsg("⚠️ PC 앱에서 실행하거나 터미널에서 `openclaw secrets configure`를 실행하세요."); return; }
    const result = await desktop.openclawSecrets();
    setMsg(result?.ok ? "OpenClaw 비밀키 보안 설정 창을 열었습니다." : `⚠️ ${result?.error || "비밀키 설정 창을 열지 못했습니다."}`);
  };

  const protectOpenClawSecrets = async () => {
    const desktop = (window as any).veDesktop;
    if (!desktop?.protectOpenClawSecrets) {
      setMsg("⚠️ 최신 PC 앱에서만 자동 보호할 수 있습니다.");
      return;
    }
    const proceed = await uiConfirm("평문 Gateway·공급자 비밀값을 보호할까요?", {
      message: "OpenClaw Gateway 토큰과 GitHub Models·NVIDIA·Brave 키를 쓰기 전용 보호 저장소로 옮기고 기존 설정·인증 캐시의 평문을 지웁니다.",
      confirmLabel: "보호 저장소로 이전",
      cancelLabel: "취소",
      danger: true,
    });
    if (!proceed) return;
    setBusy(true);
    setMsg("비밀키를 보호 저장소로 이전하고 감사를 실행하는 중…");
    try {
      const result = await desktop.protectOpenClawSecrets();
      if (!result?.ok) throw new Error(result?.error || "비밀키 보호를 완료하지 못했습니다.");
      const count = Array.isArray(result.migrated) ? result.migrated.length : 0;
      setMsg(count > 0
        ? `🔐 Gateway·공급자 비밀값 ${count}개를 보호했습니다. 평문 감사를 통과했습니다.`
        : "🔐 이전할 평문 비밀값이 없으며 보호 상태를 확인했습니다.");
      await Promise.all([refreshReadiness(), refreshSecretProtection()]);
    } catch (error: any) {
      setMsg(`⚠️ ${String(error?.message || error)}`);
    } finally {
      setBusy(false);
    }
  };

  const pullRecommendedModel = async () => {
    setMsg("");
    const desktop = (window as any).veDesktop;
    if (!desktop?.ollamaPull) {
      setMsg("⚠️ PC 앱에서 실행하거나 터미널에서 `ollama pull qwen3.5:4b`를 실행하세요.");
      return;
    }
    const model = ready?.ollama.recommendedModel || "qwen3.5:4b";
    const result = await desktop.ollamaPull(model);
    setMsg(result?.ok
      ? `${model} 다운로드 창을 열었습니다. 완료되면 ‘다시 확인’을 누르세요.`
      : `⚠️ ${result?.error || "모델 다운로드 창을 열지 못했습니다."}`);
  };

  const exportSupportReport = async () => {
    setBusy(true); setMsg("");
    try {
      const desktop = (window as any).veDesktop;
      if (!desktop?.exportSupportReport) throw new Error("PC 앱에서만 진단 보고서를 저장할 수 있습니다.");
      const result = await desktop.exportSupportReport();
      if (result?.canceled) return;
      if (!result?.ok) throw new Error(result?.error || "진단 보고서를 저장하지 못했습니다.");
      setMsg(`✅ 민감한 키를 제외한 진단 보고서를 저장했습니다: ${result.file}`);
    } catch (error: any) { setMsg(`⚠️ ${String(error?.message || error)}`); }
    finally { setBusy(false); }
  };

  const checkDesktopUpdate = async () => {
    setBusy(true); setMsg("");
    try {
      const desktop = (window as any).veDesktop;
      if (!desktop?.checkForUpdates) throw new Error("PC 앱에서만 업데이트를 확인할 수 있습니다.");
      const result = await desktop.checkForUpdates();
      setUpdate(result);
      setMsg(result?.ok ? `✅ ${result.message}` : `⚠️ ${result?.message || "업데이트를 확인하지 못했습니다."}`);
    } catch (error: any) { setMsg(`⚠️ ${String(error?.message || error)}`); }
    finally { setBusy(false); }
  };

  const exportProjects = async () => {
    setBusy(true); setMsg("");
    try {
      await downloadBackup();
      setMsg("✅ 전체 프로젝트 백업 다운로드를 시작했습니다. 안전한 별도 드라이브나 클라우드에 보관하세요.");
    } catch (error: any) { setMsg(`⚠️ ${String(error?.message || error)}`); }
    finally { setBusy(false); }
  };

  const importProjects = async (file: File) => {
    const proceed = await uiConfirm("프로젝트 백업을 복원할까요?", {
      message: "현재 프로젝트는 덮어쓰지 않습니다. 같은 프로젝트가 있으면 이름에 ‘복원본’을 붙인 새 사본으로 가져옵니다.",
      confirmLabel: "♻️ 비파괴 복원",
    });
    if (!proceed) {
      if (backupInput.current) backupInput.current.value = "";
      return;
    }
    setBusy(true); setMsg("");
    try {
      const result = await restoreBackup(file);
      setRestoredProjects(result.imported);
      const copies = result.imported.filter((item) => item.copied).length;
      const reviewCount = result.assetsNeedingReview ?? 0;
      const reviewNotice = reviewCount ? ` 다시 검토할 에셋이 ${reviewCount}건 있습니다. 아트 보관함에서 복원된 시안을 확인하세요.` : "";
      setMsg(`✅ 프로젝트 ${result.imported.length}개·파일 ${result.files.toLocaleString()}개를 복원했습니다.${copies ? ` 기존 프로젝트 ${copies}개는 복원본 사본으로 만들었습니다.` : ""}${reviewNotice}`);
      await Promise.all([refreshReadiness(), refreshBackupStatus(), useVE.getState().loadProjects()]);
    } catch (error: any) { setMsg(`⚠️ ${String(error?.message || error)}`); }
    finally {
      setBusy(false);
      if (backupInput.current) backupInput.current.value = "";
    }
  };

  // 닫는 중 — 투명 방패를 잠깐 유지한다.
  //
  // 오너 실측 2026-07-26 (C-3): "건너뛰기"를 눌렀는데 **뒤에 있던 "📥 기존 기획 팀 리뷰"가 실행돼**
  // 의도치 않은 회의가 통째로 돌았다(토큰·시간 낭비 + C-1의 방아쇠). 오버레이가 즉시 언마운트되면
  // pointerdown 이후에 도착하는 click/mouseup이 그 자리에 새로 나타난 버튼으로 떨어진다.
  // 방패를 400ms 더 씌워 그 클릭을 흡수한다. 짧아서 사용자는 못 느낀다.
  const [closing, setClosing] = useState(false);

  const subscriptionReady = Boolean(ready?.claude.subscription || ready?.codex.subscription);

  const secretProtectionMessage = (() => {
    const state = secretProtection;
    if (!state || state.status === "checking") return "보호 상태를 확인하는 중…";
    if (state.status === "not-configured") return "OpenClaw 설정 후 보호 상태를 검사할 수 있습니다.";
    if (state.status === "action-required") return `평문 비밀값 ${state.inspection?.plaintextCount || state.audit?.plaintextCount || 0}개를 보호해야 합니다.`;
    if (state.status === "error") return `해석되지 않는 SecretRef ${state.audit?.unresolvedRefCount || 0}개가 있습니다.`;
    if (state.status === "unavailable") return state.error || "OpenClaw 감사를 실행하지 못했습니다.";
    return `평문 0개 · 보호 저장소 ${state.inspection?.protectedCount || 0}개 · 감사 통과`;
  })();

  const finish = () => {
    markOnboarded();
    setClosing(true);
    setTimeout(onClose, 400);
  };

  async function openRestoredProject(id: string, reviewArt = false) {
    setBusy(true);
    try {
      const studio = useVE.getState();
      await studio.loadProjects();
      if (!useVE.getState().projects.some(project => project.id === id)) throw new Error("복원한 프로젝트를 목록에서 찾을 수 없습니다.");
      markOnboarded();
      await studio.setActiveProject(id);
      if (reviewArt) {
        onClose();
        studio.openDocViewer("art", id);
      } else {
        finish();
      }
    } catch (error) {
      setMsg(error instanceof Error ? error.message : "복원한 프로젝트를 열 수 없습니다.");
    } finally { setBusy(false); }
  }

  const saveCustom = async () => {
    setBusy(true);
    setMsg("");
    try {
      if (provider === "ollama") {
        // 로컬은 키 불필요 — 설치·모델 존재만 안내
        const info = await getModelsInfo();
        if (!info.subscription?.localReady) {
          setMsg("⚠️ Ollama가 감지되지 않았습니다. ollama.com에서 설치하고 `ollama pull qwen3.5:4b` 후 다시 시도하세요.");
          setBusy(false);
          return;
        }
        await saveSubscriptionSettings({ ...info.subscription, localFallbackEnabled: true });
        await postReadiness({ action: "set-ai-runtime", mode: "subscription" });
        finish();
        return;
      }
      if (!key.trim()) {
        setMsg("API 키를 입력하세요.");
        setBusy(false);
        return;
      }
      await registerModelKey(provider, key.trim());
      finish();
    } catch (e: any) {
      setMsg("⚠️ " + String(e?.message ?? e));
      setBusy(false);
    }
  };

  if (closing) {
    // 카드는 사라지고 클릭만 막는 투명 방패 (위 finish 주석 참조)
    return <div className="onb-shield" onClick={(e) => e.stopPropagation()} />;
  }

  return (
    <div className="onb-backdrop">
      <div className="onb-card">
        <div className="onb-brand">
          <button className="btn small" data-modal-close disabled={busy} onClick={onClose} title="설정을 바꾸지 않고 닫기 (Esc)">닫기</button>
          <span className="onb-logo">{path === "pc" ? "⚙️" : path === "keys" ? "🔐" : "🏢"}</span>
          <div>
            <div className="onb-title">{path === "pc" ? "Vision Engine 시스템 상태센터" : path === "keys" ? "AI·검색 키 연결" : "Vision Engine에 오신 걸 환영합니다"}</div>
            <div className="onb-sub dim">{path === "pc" ? "서비스·모델·보안·백업·업데이트를 한곳에서 관리합니다." : path === "keys" ? "필요한 서비스만 사용자가 직접 연결합니다." : "게임 기획부터 개발까지, AI 팀과 함께."}</div>
          </div>
        </div>

        {(path === null || path === "pc") && <a className="btn tiny" href={setupPromptUrl} download="AI_SETUP_PROMPT.txt">설치 도우미 AI용 프롬프트 저장</a>}

        {path === null && (
          <>
            <div className="onb-q">어떻게 시작할까요?</div>
            <div className="onb-choices">
              <button className="onb-choice" onClick={() => setPath("pc")}>
                <div className="onb-choice-icon">🖥️</div>
                <div className="onb-choice-title">구독으로 시작 · 기본 추천</div>
                <div className="onb-choice-desc dim">
                  Claude 또는 ChatGPT 구독에 로그인하면 시작할 수 있어요. NVIDIA 키·Ollama 설치는 필요 없습니다.
                </div>
              </button>
              <button className="onb-choice" onClick={() => {
                const studio = useVE.getState();
                studio.setView("data");
                studio.setMobilePanel("work");
                finish();
              }}>
                <div className="onb-choice-icon">📊</div>
                <div className="onb-choice-title">밸런스 표부터 열기</div>
                <div className="onb-choice-desc dim">계정 연결 없이 게임 수치를 편집하세요. 빈 프로젝트에서는 예시 표로 시작할 수 있습니다.</div>
              </button>
              {onLedger && <button className="onb-choice" onClick={() => {
                onLedger();
                finish();
              }}>
                <div className="onb-choice-icon">🎨</div>
                <div className="onb-choice-title">에셋 대장부터 열기</div>
                <div className="onb-choice-desc dim">AI 연결 없이 원본과 수정본을 비교하고 검토하세요. 사무실의 아트 스튜디오에서 다시 열 수 있습니다.</div>
              </button>}
              <button className="onb-choice" onClick={() => setPath("connect")}>
                <div className="onb-choice-icon">🔗</div>
                <div className="onb-choice-title">접속해서 쓰기</div>
                <div className="onb-choice-desc dim">
                  이미 세팅된 서버(내 노트북·다른 PC)에 연결합니다. API 키는 그 서버에 있어서 바로 시작할 수 있어요.
                </div>
              </button>
              <button className="onb-choice" onClick={() => setPath("custom")}>
                <div className="onb-choice-icon">🔧</div>
                <div className="onb-choice-title">추가 모델 연결 · 선택 사항</div>
                <div className="onb-choice-desc dim">
                  로컬 Ollama나 외부 API를 추가로 활용할 때만 설정하세요. 구독 사용의 필수 준비물이 아닙니다.
                </div>
              </button>
            </div>
            <button className="onb-skip" onClick={() => setPath("keys")}>🔐 Gemini·GitHub·NVIDIA·Brave 키 직접 관리</button>
          </>
        )}

        {path === "pc" && (
          <>
            <div className="onb-q">{ready?.aiRuntime === "subscription" ? subscriptionReady ? "구독 연결 준비 완료" : "구독 로그인으로 시작하세요" : "고급 로컬/API 모드"}</div>
            <p className="onb-p dim">Claude·Codex 중 하나만 연결해도 기획·대화가 가능합니다. 목표 작업판에서는 Codex가 기획·검토하고 Claude가 구현 변경안을 만듭니다. 개발 작업에서 자동 배정을 선택하면 구현 요청이 목표 초안으로 열립니다. Codex를 직접 선택해 파일을 수정하려면 Codex 로그인과 작업 폴더가 필요합니다. 로그인 확인은 실제 응답 성공과 다릅니다.</p>
            <p className="onb-p dim">Ollama·NVIDIA 키·OpenClaw는 구독 사용에 필수가 아닙니다. 대체 연결 없이 구독 한도가 끝나면 중지하고, 한도 회복 후 같은 요청을 다시 실행하세요.</p>
            <button className="btn small" disabled={busy || !subscriptionReady || ready?.aiRuntime !== "subscription"} onClick={() => void testSubscription()}>실제 응답 확인 (구독 사용량 소모)</button>
            {!ready ? <p className="onb-p dim">상태를 확인하는 중…</p> : (
              <div className="onb-ready-grid">
                <div className={`onb-ready ${ready.data.projects > 0 ? "ok" : "warn"}`}>
                  <b>{ready.data.projects > 0 ? "✅" : "⚠️"} 프로젝트 데이터</b>
                  <span>{ready.data.projects}개 · {ready.data.root || "원격 서버"}</span>
                  <button className="btn tiny" onClick={() => void importExistingData()} disabled={busy}>기존 데이터 가져오기</button>
                </div>
                <div className={`onb-ready ${ready.aiRuntime === "subscription" && subscriptionReady ? "ok" : "warn"}`}>
                  <b>{ready.aiRuntime === "subscription" ? "✨" : "⚙️"} 기본 AI 실행 방식</b>
                  <span>{ready.aiRuntime === "subscription"
                    ? subscriptionReady ? "구독 AI · 역할 배정 사용" : "구독 AI 선택됨 · 로그인이 필요합니다."
                    : "OpenClaw · 로컬/API 제공자"}</span>
                  <div className="onb-ready-actions">
                    <button className="btn tiny" onClick={() => void setAiRuntime("subscription")} disabled={busy || ready.aiRuntime === "subscription"}>구독 AI 사용</button>
                    <button className="btn tiny" onClick={() => void setAiRuntime("openclaw")} disabled={busy || ready.aiRuntime === "openclaw"}>OpenClaw 사용</button>
                  </div>
                </div>
                <div className={`onb-ready ${ready.claude.subscription ? "ok" : ""}`}>
                  <b>{ready.claude.subscription ? "✅" : "○"} Claude Code · 목표 구현</b>
                  <span>{ready.claude.detail}{ready.claude.version ? ` · v${ready.claude.version}` : ""}</span>
                  <button className="btn tiny" onClick={() => void loginClaude()}>Claude 구독 로그인</button>
                </div>
                <div className={`onb-ready ${ready.codex.subscription ? "ok" : ""}`}>
                  <b>{ready.codex.subscription ? "✅" : "○"} Codex · 목표 기획·검토</b>
                  <span>{ready.codex.detail}{ready.codex.version ? ` · v${ready.codex.version}` : ""}</span>
                  <button className="btn tiny" onClick={() => void loginCodex()}>ChatGPT 구독 로그인</button>
                </div>
                <details open={ready.aiRuntime === "openclaw"}>
                <summary>추가 연결 · 로컬/API/OpenClaw (선택)</summary>
                <p>사용하지 않는 구성요소는 설치하지 않아도 됩니다. 자동 대체는 사이드바 ‘구독 모델·선택형 대체 연결’에서 별도로 허용하세요. 외부 API는 추가 비용이 발생할 수 있습니다.</p>
                <div className="onb-ready">
                  <b>{ready.gateway.running ? "✅" : "⚠️"} OpenClaw Gateway</b>
                  <span>{ready.gateway.running ? `실행 중 · 에이전트 ${ready.gateway.agents}명` : ready.gateway.configured ? "설정됨 · 현재 중지" : "초기 설정 필요"}{ready.gateway.version ? ` · v${ready.gateway.version}` : ""}</span>
                  <div className="onb-ready-actions">
                    <button className="btn tiny" onClick={() => void startOpenClaw()}>Gateway 시작</button>
                    {!ready.gateway.running && <button className="btn tiny" onClick={() => void onboardOpenClaw()}>OpenClaw 온보딩</button>}
                    <button className="btn tiny" onClick={() => void configureOpenClawSecrets()}>고급 비밀키 설정</button>
                  </div>
                </div>
                {ready.desktop && (
                  <div className={`onb-ready ${secretProtection?.ok ? "ok" : "warn"}`}>
                    <b>{secretProtection?.ok ? "✅" : secretProtection?.status === "checking" ? "⏳" : "⚠️"} 비밀정보 보호</b>
                    <span>{secretProtectionMessage}</span>
                    <div className="onb-ready-actions">
                      {secretProtection?.status === "action-required" && (
                        <button className="btn tiny" onClick={() => void protectOpenClawSecrets()} disabled={busy || secretAuditBusy}>평문 키 보호</button>
                      )}
                      <button className="btn tiny" onClick={() => void refreshSecretProtection()} disabled={secretAuditBusy}>
                        {secretAuditBusy ? "감사 중…" : "보호 상태 다시 검사"}
                      </button>
                    </div>
                  </div>
                )}
                <div className="onb-ready">
                  <b>{ready.ollama.running && ready.ollama.recommendedInstalled ? "✅" : "○"} 로컬 AI · Ollama (선택)</b>
                  <span>{ready.ollama.running
                    ? `v${ready.ollama.version || "확인 중"} · 모델 ${ready.ollama.models?.length ?? 0}개${ready.ollama.recommendedInstalled ? ` · ${ready.ollama.recommendedModel || "qwen3.5:4b"} 준비됨` : " · 추천 모델 필요"}`
                    : "미연결 · 구독 사용에는 필요하지 않습니다."}</span>
                  {!ready.ollama.recommendedInstalled && <button className="btn tiny" onClick={() => void pullRecommendedModel()}>추천 모델 받기</button>}
                </div>
                <button className="btn" onClick={()=>window.dispatchEvent(new Event("ve:gemini"))}>Gemini 키 관리 · 이미지와 문서 검토</button>
            <UserKeyCenter onNotice={setMsg} />
                </details>
                <div className={`onb-ready ${ready.codex.workdir.exists && ready.codex.workdir.writable ? "ok" : "warn"}`}>
                  <b>{ready.codex.workdir.exists && ready.codex.workdir.writable ? "✅" : "⚠️"} 구독 AI 작업 폴더</b>
                  <span title={ready.codex.workdir.dir}>{ready.codex.workdir.dir || "선택되지 않음"}</span>
                  <button className="btn tiny" onClick={() => void chooseCodexWorkdir()} disabled={busy}>코딩 폴더 선택</button>
                </div>
                <div className="onb-ready ok">
                  <b>✨ 업데이트로 추가된 기능</b>
                  <span>목표 작업판에서 역할별 구독 모델과 수정 범위, 검증 절차를 설정할 수 있습니다.</span>
                </div>
                <div className={`onb-ready ${backup?.projects ? "ok" : "warn"}`}>
                  <b>💾 프로젝트 백업·복원</b>
                  <span>
                    {backup
                      ? `${backup.projects}개 프로젝트 · ${backup.files.toLocaleString()}개 파일 · ${(backup.bytes / 1024 / 1024).toFixed(1)}MB`
                      : "서버 PC에서 백업 상태를 확인할 수 있습니다."}
                  </span>
                  <div className="onb-ready-actions">
                    <button className="btn tiny" onClick={() => void exportProjects()} disabled={busy || !backup?.projects}>전체 백업</button>
                    <button className="btn tiny" onClick={() => backupInput.current?.click()} disabled={busy}>백업 복원</button>
                    {restoredProjects.map(({ id, assetsNeedingReview }) => <div key={id} className="flex flex-wrap items-center gap-2" role="group" aria-label={projects.find(project => project.id === id)?.name || id}>
                      <span>{projects.find(project => project.id === id)?.name || id}</span>
                      <button className="btn tiny" disabled={busy} onClick={() => void openRestoredProject(id)}>복원한 프로젝트 열기</button>
                      {!!assetsNeedingReview && <button className="btn tiny" disabled={busy} onClick={() => void openRestoredProject(id, true)}>복원 에셋 {assetsNeedingReview}건 검토</button>}
                    </div>)}
                    <input
                      ref={backupInput}
                      type="file"
                      accept=".vebackup,application/vnd.vision-engine.backup"
                      hidden
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void importProjects(file);
                      }}
                    />
                  </div>
                </div>
                {update && <BuildInfo update={update} />}
                <ReleaseEvidenceViewer currentVersion={update?.currentVersion} buildId={update?.identity?.id} />
                {update && (
                  <div className={`onb-ready ${["error", "backup-error", "disabled"].includes(update.status) ? "warn" : "ok"}`}>
                    <b>{["error", "backup-error", "disabled"].includes(update.status) ? "⚠️" : update.status === "downloading" ? "⬇️" : update.status === "backing-up" ? "💾" : "✅"} Vision Engine 업데이트</b>
                    <span>
                      데스크톱 앱 v{update.currentVersion} · Studio 서버 {ready?.studioVersion ? "v" + ready.studioVersion : ready ? "버전 정보 없음" : "확인 중"}
                      {ready?.studioVersion && ready.studioVersion !== update.currentVersion && " · 앱과 서버의 버전이 다릅니다."}
                      {" · "}{update.message}
                      {update.status === "downloading" ? ` · ${Math.round(update.progress || 0)}%` : ""}
                      {update.backupName ? ` · 보호 백업: ${update.backupName}` : ""}
                    </span>
                    <button
                      className="btn tiny"
                      onClick={() => void checkDesktopUpdate()}
                      disabled={busy || ["disabled", "downloading", "backing-up", "scheduled"].includes(update.status)}
                    >
                      {update.status === "backup-error" ? "백업 다시 시도" : update.status === "scheduled" ? "종료 시 설치 예약됨" : "업데이트 확인"}
                    </button>
                  </div>
                )}
              </div>
            )}
            {msg && <div className="onb-msg">{msg}</div>}
            <div className="onb-actions">
              <button className="btn" onClick={() => setPath(null)} disabled={busy}>← 뒤로</button>
              <button className="btn" onClick={() => void exportSupportReport()} disabled={busy || !ready?.desktop}>진단 보고서 저장</button>
              <button className="btn" onClick={() => void refreshReadiness()} disabled={busy}>다시 확인</button>
              <button className="btn primary" onClick={finish}>확인하고 시작 →</button>
            </div>
          </>
        )}

        {path === "keys" && (
          <>
            <p className="onb-p dim">
              Vision Engine은 공용 키를 포함하지 않습니다. Windows 앱의 개인 NVIDIA·Gemini 키는 이 계정으로 암호화합니다. OpenClaw용 키는 별도로 등록합니다.
              등록된 원문은 화면·프로젝트·진단 보고서에 다시 표시하지 않습니다.
            </p>
            <button className="btn" onClick={()=>window.dispatchEvent(new Event("ve:gemini"))}>Gemini 키 관리 · 이미지와 문서 검토</button>
            <UserKeyCenter onNotice={setMsg} />
            {msg && <div className="onb-msg">{msg}</div>}
            <div className="onb-actions">
              <button className="btn" onClick={() => setPath(null)} disabled={busy}>← 시작 메뉴</button>
              <button className="btn" onClick={() => setPath("pc")} disabled={busy}>시스템 상태 함께 보기</button>
              <button className="btn primary" onClick={finish}>완료</button>
            </div>
          </>
        )}

        {path === "connect" && (
          <>
            <div className="onb-q">접속 버전 — 바로 시작</div>
            <p className="onb-p dim">
              이 창은 이미 서버에 연결돼 있습니다. 서버에 등록된 모델·키를 그대로 사용합니다.
              <br />
              다른 PC에서 이 프로그램(데스크톱 앱)을 쓰는 경우, 앱의 서버 주소 설정에서 서버 PC의 주소를 넣으면 됩니다.
            </p>
            <div className="onb-actions">
              <button className="btn" onClick={() => setPath(null)}>
                ← 뒤로
              </button>
              <button className="btn primary" onClick={finish}>
                시작하기 →
              </button>
            </div>
          </>
        )}

        {path === "custom" && (
          <>
            <div className="onb-q">선택형 연결 — 로컬·외부 API</div>
            <p className="onb-p dim">구독만 사용하려면 뒤로 돌아가 구독 로그인을 선택하세요. 아래 연결은 선택 사항이며, API 키 등록만으로 유료 API 자동 전환에 동의한 것은 아닙니다.</p>
            <div className="onb-providers">
              <button
                className={`onb-prov ${provider === "ollama" ? "on" : ""}`}
                onClick={() => setProvider("ollama")}
              >
                <b>🖥️ 로컬 Ollama</b>
                <span className="onb-tag ok">선택 · 로컬 실행</span>
                <span className="dim">내 PC에서 실행. 키 불필요. 데이터가 밖으로 안 나감.</span>
              </button>
              <button
                className={`onb-prov ${provider === "nvidia" ? "on" : ""}`}
                onClick={() => setProvider("nvidia")}
              >
                <b>☁️ NVIDIA (클라우드)</b>
                <span className="onb-tag">선택 · 외부 API</span>
                <span className="dim">본인 키로 연결합니다. 요금·제공 한도는 제공자 계정에서 확인하세요.</span>
              </button>
              <button
                className={`onb-prov ${provider === "github" ? "on" : ""}`}
                onClick={() => setProvider("github")}
              >
                <b>☁️ GitHub Models</b>
                <span className="onb-tag warn">유료 결제 필요</span>
                <span className="dim">무료 티어는 토큰 한도가 낮아 실사용 불가. 유료 시에만.</span>
              </button>
            </div>

            {provider !== "ollama" && (
              <input
                className="onb-key"
                type="password"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={provider === "nvidia" ? "nvapi-... (build.nvidia.com에서 발급)" : "GitHub PAT (models:read 권한)"}
                autoComplete="new-password"
                spellCheck={false}
              />
            )}
            {provider === "ollama" && (
              <p className="onb-p dim">
                RTX 4060 8GB 기준 추천 모델은 <code>qwen3.5:4b</code>입니다. 로컬 추론·도구 호출·구조화 출력과 이미지 입력을 지원합니다.
                아직 없으면 <button className="btn tiny" onClick={() => void pullRecommendedModel()}>추천 모델 받기</button>
              </p>
            )}
            {msg && <div className="onb-msg">{msg}</div>}

            <div className="onb-actions">
              <button className="btn" onClick={() => setPath(null)} disabled={busy}>
                ← 뒤로
              </button>
              <button className="btn primary" onClick={() => void saveCustom()} disabled={busy}>
                {busy ? "설정 중…" : provider === "ollama" ? "로컬 대체 연결 →" : "키 저장 →"}
              </button>
            </div>
          </>
        )}

        <button className="onb-skip" onClick={finish}>
          나중에 설정 · 건너뛰기
        </button>
      </div>
    </div>
  );
}
