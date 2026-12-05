import { useEffect, useState } from "react";
import { Markdown } from "./Markdown";

export function ReleaseReport({ url, label, reviewKey }: { url: string; label: string; reviewKey?: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setText("");
    setError("");
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok || !response.headers.get("content-type")?.startsWith("text/markdown")) {
          throw new Error("보고서 응답 형식 오류");
        }
        const content = await response.text();
        if (!content.trim()) throw new Error("빈 보고서");
        if (!controller.signal.aborted) setText(content);
      } catch {
        if (!controller.signal.aborted) setError("보고서를 불러오지 못했습니다. 닫았다가 다시 열어 주세요.");
      }
    }
    void load();
    return () => controller.abort();
  }, [open, url, reviewKey]);
  return <section aria-label={label}>
    <button className="btn small" aria-expanded={open} onClick={() => {
      setText(""); setError(""); setOpen(!open);
    }}>{label} {open ? "닫기" : "열기"}</button>{" "}
    <a className="btn small" href={url}>{label} 내려받기</a>
    {open && (error ? <p role="alert">{error}</p> : text ? <Markdown text={text} /> : <p role="status">보고서를 불러오는 중…</p>)}
  </section>;
}
