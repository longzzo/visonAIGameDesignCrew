import {useEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {parseLedger, passedGate} from "../lib/acceptanceLedger";

type Folder = {
  getFileHandle(name: string): Promise<{getFile(): Promise<File>}>;
  getDirectoryHandle(name: string): Promise<Folder>;
};
const maxNote = 1024 * 1024;
const maxEvidence = 4 * maxNote;
async function noteText(file: File) {
  if (file.size > maxNote) throw new Error("1 MiB 이하의 인수표를 선택하세요.");
  return file.text();
}
export function AcceptanceLedger({onClose}: {onClose: () => void}) {
  const modal = useRef<HTMLDialogElement>(null);
  const previewHeading = useRef<HTMLParagraphElement>(null);
  const folder = useRef<Folder>();
  const operation = useRef(0);
  const [ledger, setLedger] = useState<ReturnType<typeof parseLedger>>();
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<{name: string; text?: string; image?: string}>();
  const picker = (window as Window & {showDirectoryPicker?: (options: {mode: "read"}) => Promise<Folder>}).showDirectoryPicker;
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => { operation.current++; dialog.close(); };
  }, []);
  useEffect(() => () => { if (preview?.image) URL.revokeObjectURL(preview.image); }, [preview]);
  useEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);
  async function load(source: () => Promise<{file: File; directory?: Folder}>) {
    const token = ++operation.current;
    try {
      const {file, directory} = await source();
      const parsed = parseLedger(await noteText(file));
      if (token !== operation.current) return;
      folder.current = directory;
      setLedger(parsed); setQuery(""); setPending(false); setPreview(undefined); setMessage("");
    } catch (error) {
      if (token !== operation.current || (error instanceof DOMException && error.name === "AbortError")) return;
      setMessage(error instanceof Error && !(error instanceof DOMException) ? error.message : "17-internal-acceptance.md가 있는 계획 폴더를 선택하세요.");
    }
  }
  async function openEvidence(name: string) {
    const token = ++operation.current;
    setPreview(undefined); setMessage("");
    try {
      let dir = folder.current;
      if (!dir) throw new Error("증거 파일을 보려면 계획 폴더를 여세요.");
      const segments = name.split("/");
      const filename = segments.pop()!;
      for (const segment of segments) dir = await dir.getDirectoryHandle(segment);
      const file = await (await dir.getFileHandle(filename)).getFile();
      if (file.size > maxEvidence) throw new Error("미리보기 한도는 4 MiB입니다.");
      if (token !== operation.current) return;
      if (/\.png$/i.test(filename)) {
        setPreview({name, image: URL.createObjectURL(new Blob([file], {type:"image/png"}))});
      } else if (/\.(json|md|txt|csv)$/i.test(filename)) {
        const text = await file.text();
        if (token === operation.current) setPreview({name, text});
      } else throw new Error("JSON·텍스트·CSV·PNG 기록을 미리 볼 수 있습니다.");
    } catch (error) {
      if (token === operation.current) setMessage(error instanceof DOMException ? "선택한 폴더에서 해당 기록을 열 수 없습니다." : (error as Error).message);
    }
  }
  const gates = ledger?.gates || [];
  const completed = gates.filter(passedGate).length;
  const matches = gates.filter(gate => (!pending || !passedGate(gate)) && [gate.id,gate.requirement,gate.status].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return createPortal(<dialog ref={modal} aria-label="사내 앱 인수표" className="dialog-input" onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={event=>event.stopPropagation()}>
    <div className="knowledge-form">
      <strong className="dialog-title">사내 앱 인수표</strong>
      <button className="btn small" onClick={onClose}>인수표 닫기</button>
      <p>옵시디안의 제작 계획 폴더를 열면 인수 조건과 실행 증거를 함께 볼 수 있습니다.</p>
      {picker && <button className="btn" onClick={() => void load(async () => {
        const directory = await picker.call(window,{mode:"read"});
        return {directory, file: await (await directory.getFileHandle("17-internal-acceptance.md")).getFile()};
      })}>계획 폴더 열기</button>}
      <label>인수표 파일 열기 (.md)<input type="file" accept=".md,text/markdown" onChange={event => {
        const file = event.target.files?.[0]; event.target.value="";
        if (file) void load(async () => ({file}));
      }}/></label>
      {ledger && <>
        <strong>인수표 {ledger.version} · 검증 {completed}/{gates.length} ({(100*completed/gates.length).toFixed(1)}%)</strong>
        <label>항목 검색<input className="dialog-input" value={query} onChange={event=>setQuery(event.target.value)}/></label>
        <label><input type="checkbox" checked={pending} onChange={event=>setPending(event.target.checked)}/> 남은 항목만 보기</label>
        {preview && <section aria-label="증거 미리보기">
          <button className="btn small" onClick={()=>setPreview(undefined)}>미리보기 닫기</button>
          <p ref={previewHeading} tabIndex={-1} className="break-all">{preview.name}</p>
          {preview.image ? <img className="max-w-full" width="260" src={preview.image} alt="선택한 검증 화면"/> : <label>기록 내용<textarea aria-label="증거 파일 내용" rows={8} cols={24} wrap="soft" readOnly value={preview.text}/></label>}
        </section>}
        <p role="status">{matches.length}개 표시 {message}</p>
        {matches.map(gate=><details key={gate.id}><summary>{gate.id} · {gate.requirement} · {gate.status}</summary>
          {gate.references.length ? gate.references.map(ref=><button className="btn small" key={ref} onClick={()=>void openEvidence(ref)}>{ref.slice(9)}</button>) : <p>연결된 증거 파일 없음</p>}
        </details>)}
      </>}
      {!ledger && message && <p role="status">{message}</p>}
    </div>
  </dialog>,document.body);
}
