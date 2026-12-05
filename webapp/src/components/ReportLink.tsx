import { useState } from "react";
import { useVE } from "../store";

export function ReportLink({ timestamp }: { timestamp: number }) {
  const openReport = useVE(state => state.openReport);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const open = async () => {
    setLoading(true); setError("");
    try { await openReport(timestamp, true); }
    catch { setError("보고서를 열 수 없습니다. 보고서함에서 파일이 남아 있는지 확인하세요."); }
    finally { setLoading(false); }
  };
  return <><button className="btn small" disabled={loading} onClick={() => void open()}>
    {loading ? "보고서 여는 중…" : "작성된 보고서 열기"}
  </button>{error && <p role="alert">{error}</p>}</>;
}
