import { useEffect, useState } from "react";

export type GuestPoint = {
  variant: "A" | "B";
  x: number;
  y: number;
  label: string;
};

type Invite = {
  permission?: "view" | "review";
  inviteId: string;
  label: string;
  expiresAt: number;
  focusUntil?: number;
  reply?: unknown;
  restoredFrom?: string;
  imported?: boolean;
};
export function FrameInvites({
  endpoint,
  busy,
  run,
  preview,
  point,
  onGuestPoint,
}: {
  endpoint: string;
  point?: { variant: "A" | "B"; x: number; y: number } | null;
  onGuestPoint: (value: GuestPoint | null) => void;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
  preview: (file: File, inviteId?: string) => Promise<void>;
}) {
  const [items, setItems] = useState<Invite[]>([]);
  const [history,setHistory]=useState<(Invite & {createdAt:number;revokedAt?:number;active:boolean})[]>([]);
  const [historyError,setHistoryError]=useState("");
  const [link, setLink] = useState<{ inviteId: string; url: string }>();
  const [label, setLabel] = useState("");
  const [permission,setPermission]=useState("review");
  const [confirmed, setConfirmed] = useState(false);
  const [watch, setWatch] = useState<Invite | null>(null);
  const [watchError, setWatchError] = useState("");
  useEffect(() => {
    if (!watch) return;
    let cancelled = false,
      timer = 0,
      expiry = 0;
    const clear = () => {
      window.clearTimeout(expiry);
      onGuestPoint(null);
    };
    const poll = async () => {
      if (document.hidden) {
        clear();
        timer = window.setTimeout(poll, 2000);
        return;
      }
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "frame-invites",
            command: "guest-point",
            inviteId: watch.inviteId,
          }),
          signal: AbortSignal.timeout(5000),
        });
        const data = await response.json();
        if (cancelled) return;
        if (!response.ok || !data.ok || !data.active) throw Error();
        const remaining = (data.point?.until ?? 0) - Date.now();
        if (remaining > 0) {
          window.clearTimeout(expiry);
          onGuestPoint({ ...data.point, label: watch.label });
          expiry = window.setTimeout(clear, remaining);
        } else clear();
        timer = window.setTimeout(poll, 1200);
      } catch {
        if (!cancelled) {
          clear();
          setWatch(null);
          setWatchError(
            "위치 보기가 종료됐습니다. 연결과 초대 상태를 확인하세요."
          );
        }
      }
    };
    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      clear();
    };
  }, [watch, endpoint, onGuestPoint]);
  const manage = (command: string, inviteId?: string) =>
    void run(async () => {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "frame-invites",
          command,
          inviteId,
          point:
            command === "focus" && point
              ? { variant: point.variant, x: point.x, y: point.y }
              : undefined,
          label,
          permission,
          confirmed: command === "remove" || confirmed,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok)
        throw Error(data.error || "초대를 확인하지 못했습니다.");
      setItems(data.invites);
      setHistory(data.history??[]);
      setHistoryError(data.historyError??"");
      if (
        inviteId === watch?.inviteId &&
        ["remove", "revoke"].includes(command)
      )
        setWatch(null);
      if (data.link) {
        setLink(data.link);
        setConfirmed(false);
      } else if (
        inviteId === link?.inviteId &&
        ["remove", "revoke"].includes(command)
      )
        setLink(undefined);
    });
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !busy) manage("list");
      }}
    >
      <summary>빌드 검토 초대·수신함</summary>
      <fieldset disabled={busy} className="knowledge-form">
        <p>
          링크를 가진 사람은 1시간 동안 이 빌드의 A/B 화면과 시안 이름을 볼 수 있습니다.
          이름은 본인 인증이 아닙니다. 철회해도
          이미 받은 사본은 회수할 수 없습니다.
          표시 이름과 권한 이력은 초대를 지워도 이 프로젝트와 백업에 남습니다.
        </p>
        <label>새 초대 권한<select value={permission} onChange={e=>{setPermission(e.target.value);setConfirmed(false)}}>
          <option value="view">열람만 · 담당자 위치 보기</option>
          <option value="review">의견 제출 · 답장 1건과 양방향 위치 공유</option>
        </select></label>
        <p>
          기본 링크는 이 PC에서만 열립니다. 다른 PC에서 열려면 관리자가 별도
          검토 포트에 HTTPS를 설정해야 합니다. 앱을 종료하면 초대는 끝납니다.
          받은 답장은 지울 때까지 이 PC의 프로젝트에 남습니다.
        </p>
        <label>
          검토자 표시 이름
          <input
            maxLength={60}
            value={label}
            onChange={(e) => {
              setLabel(e.target.value);
              setConfirmed(false);
            }}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          이 빌드 화면과 시안 이름을 공유할 권한이 있습니다.
        </label>
        <button
          type="button"
          className="btn"
          disabled={!confirmed || !label.trim()}
          onClick={() => manage("create")}
        >
          1시간 초대 만들기
        </button>
        <button type="button" className="btn" onClick={() => manage("list")}>
          수신함 새로고침
        </button>
        {watchError && <p role="status">{watchError}</p>}
        {historyError && <p role="alert">{historyError}</p>}
        <details>
          <summary>이 빌드의 초대 이력 · {history.length}건</summary>
          <p>최대 200건을 보관합니다. 현재 상태는 수신함 새로고침으로 확인하세요. 기록은 실제 열람 여부를 뜻하지 않습니다.</p>
          <ol>{history.map(row=><li key={row.inviteId}>
            <strong>{row.label} · {row.permission==="view"?"열람만":"의견 제출"} · {row.inviteId.slice(0,8)}</strong>
            <p>발급 {new Date(row.createdAt).toLocaleString()} · 만료 예정 {new Date(row.expiresAt).toLocaleString()}</p>
            <p>{row.revokedAt ? "철회 "+new Date(row.revokedAt).toLocaleString() : row.expiresAt<=Date.now() ? "유효 기간 지남" : row.active ? "조회 당시 유효" : "현재 앱에서 접근 종료"}</p>
          </li>)}</ol>
        </details>
        {items.map((item) => (
          <section key={item.inviteId}>
            <strong>
              {item.label} · {item.permission === "view" ? "열람만" : "의견 제출"} ·{" "}
              {item.expiresAt > Date.now()
                ? new Date(item.expiresAt).toLocaleTimeString() + " 만료"
                : "접근 종료"}
            </strong>
            {link?.inviteId === item.inviteId &&
              item.expiresAt > Date.now() && (
                <label>
                  지금 복사할 초대 링크
                  <input
                    readOnly
                    value={link.url}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </label>
              )}
            {item.restoredFrom && (
              <p>
                백업에서 복원 · {item.restoredFrom} ·{" "}
                {item.imported
                  ? "복원 당시 주석에 반영됨"
                  : "답장을 확인하세요"}
              </p>
            )}
            {item.expiresAt > Date.now() && (
              <div>
                {item.permission !== "view" && <label>
                  <input
                    type="checkbox"
                    checked={watch?.inviteId === item.inviteId}
                    onChange={(e) => {
                      setWatchError("");
                      setWatch(e.currentTarget.checked ? item : null);
                    }}
                  />
                  검토자 위치 보기 · {item.label}
                </label>}
                <p>
                  검토자가 ‘담당자 위치 보기’를 켜면 이 초대에만 좌표가
                  표시됩니다.
                </p>
                <button
                  type="button"
                  className="btn"
                  disabled={!point}
                  onClick={() => manage("focus", item.inviteId)}
                >
                  {point
                    ? `${point.variant} · 가로 ${Math.round(
                        point.x * 100
                      )}% 세로 ${Math.round(point.y * 100)}% · 30초 표시`
                    : "먼저 A/B 화면에서 위치 선택"}
                </button>
                {item.focusUntil && item.focusUntil > Date.now() && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => manage("clear-focus", item.inviteId)}
                  >
                    위치 표시 취소
                  </button>
                )}
              </div>
            )}
            {item.reply != null && !item.imported && (
              <button
                type="button"
                className="btn"
                onClick={() =>
                  void run(() =>
                    preview(
                      new File(
                        [JSON.stringify(item.reply)],
                        item.label + ".json"
                      ), item.inviteId
                    )
                  )
                }
              >
                답장 미리보기
              </button>
            )}
            {item.expiresAt > Date.now() && (
              <button
                type="button"
                className="btn"
                onClick={() => manage("revoke", item.inviteId)}
              >
                접근 철회
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (
                  window.confirm(
                    "초대와 받은 답장을 지울까요? 가져온 주석은 유지됩니다."
                  )
                )
                  manage("remove", item.inviteId);
              }}
            >
              초대·받은 답장 지우기
            </button>
          </section>
        ))}
      </fieldset>
    </details>
  );
}
