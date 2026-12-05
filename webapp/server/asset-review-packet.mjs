import crypto from "node:crypto";

export const FRAME_REPLY_LIMIT = 128 * 1024;
export const FRAME_REPLY_PINS = 20;
const variants = ["A", "B"];

export function reviewPacketKey(record, evidence) {
  return crypto.createHash("sha256").update(JSON.stringify([
    "ve-frame-review-v1", record.project, record.id, evidence.id,
    ...variants.map(key => evidence.report.runs["Run-" + key].screenshotSha256),
  ])).digest("hex");
}

const readableJson = value => JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

export function renderAssetReviewPacket(record, evidence, inviteToken, viewOnly = false) {
  const nonce = crypto.randomBytes(20).toString("base64");
  const label = id => {
    const index = record.candidates.findIndex(candidate => candidate.id === id);
    return index < 0 ? id : `시안 ${index + 1} · ${record.candidates[index].name}`;
  };
  const parent = record.candidates.find(candidate => candidate.id === evidence.candidateIds.B)?.retouch?.parentId;
  const descriptor = { kind: "ve-frame-review", schema: 1, packetKey: reviewPacketKey(record, evidence), evidenceId: evidence.id,
    labels: Object.fromEntries(variants.map(key => [key, label(evidence.candidateIds[key])])),
    parentLabel: parent && parent !== evidence.candidateIds.A ? label(parent) : "",
    hashes: Object.fromEntries(variants.map(key => [key, evidence.report.runs["Run-" + key].screenshotSha256])), maxPins: FRAME_REPLY_PINS };
  const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-" + nonce + "'; base-uri 'none'; form-action 'none'; connect-src " + (inviteToken ? "'self'" : "'none'");
  const images = variants.map(key => {
    const caption = key === "A" ? "기준 빌드 A" : "리터치 빌드 B";
    return '<figure><figcaption>' + caption + ' · <span id="label-' + key + '"></span></figcaption><div class="frame"><button class="surface" type="button" aria-label="' + key
      + ' 화면 주석 위치 지정" data-frame="' + key + '"><img alt="' + caption + ' Windows 캡처" src="data:image/png;base64,'
      + evidence.frames[key] + '"></button><div class="pins" data-pins="' + key + '"></div></div><p class="build">빌드 ID '
      + evidence.report.builds[key].BuildGUID + '</p></figure>';
  }).join("");
  const scene = evidence.sceneLabel?.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const heading = scene ? "A/B 프레임 검토 · " + scene : "A/B 프레임 검토";
  const intro = viewOnly ? '<p>열람 전용 초대입니다. 담당자가 표시한 위치를 볼 수 있습니다.</p><p id="parent" hidden></p><div class="pair">' : instructions;
  const payload = viewOnly ? {viewOnly,labels:descriptor.labels,parentLabel:descriptor.parentLabel} : descriptor;
  const html = htmlStart + policy + '" />' + htmlHead + '<h1>' + heading + '</h1>' + intro + images + (viewOnly ? "</div></main>" : htmlBody)
    + '<script type="application/json" nonce="' + nonce + '" id="packet">' + readableJson(payload) + "</script>"
    + '<script nonce="' + nonce + '">(' + reviewPacketApp.toString() + ")(" + (inviteToken ? readableJson(inviteToken) : "") + ");</script></body></html>";
  return { html, policy };
}

const htmlStart = '<!doctype html><html lang="ko"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta http-equiv="Content-Security-Policy" content="';
const htmlHead = '<title>Vision Engine A/B 프레임 검토</title><style>'
  + 'body{margin:0;background:#101622;color:#eaf1fd;font:16px/1.5 system-ui,sans-serif}main{max-width:1200px;margin:auto;padding:24px}'
  + 'h1{font-size:25px;margin:0}h2{font-size:18px;margin:0 0 10px}.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}'
  + 'figure,section{margin:0;background:#1a2435;padding:14px;border-radius:10px}section{margin-top:16px}'
  + '.frame{position:relative;margin-top:10px}.surface{padding:0;border:0;width:100%;display:block;cursor:crosshair;background:#111}'
  + '.surface img{display:block;width:100%;height:auto}.pins{position:absolute;inset:0;pointer-events:none}'
  + '.pin{position:absolute;transform:translate(-50%,-50%);min-width:24px;min-height:24px;border:2px solid white;border-radius:50%;background:#6743bd;color:white;text-align:center;font-weight:bold}'
  + '.pending{color:#1c2232;background:#f4ce78}.build{font-size:12px;overflow-wrap:anywhere;color:#aebed5}'
  + 'label{display:block;margin:8px 0}textarea,input,button{font:inherit}textarea,input{background:#101622;color:#fff;border:1px solid #4b5d80;border-radius:6px;padding:6px;max-width:100%;box-sizing:border-box}'
  + 'input[type=number]{width:90px}textarea{display:block;width:100%;min-height:88px}button{color:#eaf1fd;background:#263a5c;border:1px solid #59739f;border-radius:6px;padding:6px 10px}'
  + 'button:disabled{opacity:.55}button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid #ffda82;outline-offset:2px}'
  + '#coordinates{display:flex;gap:14px;align-items:center;flex-wrap:wrap}li{margin:12px 0;overflow-wrap:anywhere}li p{white-space:pre-wrap}#status{color:#ffda82}'
  + 'h1{overflow-wrap:anywhere}@media(max-width:700px){.pair{grid-template-columns:1fr}main{padding:14px}}</style></head><body><main>';
const instructions = '<p>검토할 빌드 화면에서 위치를 고르고 의견을 적은 뒤 답장 JSON을 검토 요청자에게 전달하세요.</p><p id="parent" hidden></p><div class="pair">';
const htmlBody = '</div><section><h2>새 주석</h2><form id="review"><div id="coordinates"><strong id="target">프레임을 선택하세요</strong>'
  + '<label>가로 % <input id="x" name="x" type="number" min="0" max="100" step=".1" value="50" required /></label>'
  + '<label>세로 % <input id="y" name="y" type="number" min="0" max="100" step=".1" value="50" required /></label></div>'
  + '<label>검토자 표시 이름 <input id="author" name="author" maxlength="80" required /></label>'
  + '<label>검토 메모 <textarea id="note" name="note" maxlength="1200" required></textarea></label><button id="add" disabled>주석 추가</button></form>'
  + '<label>저장한 답장 이어쓰기 <input id="resume" type="file" accept=".json,application/json"></label>'
  + '<ol aria-label="작성한 주석" id="items"></ol><button id="download" type="button" disabled>답장 JSON 내려받기</button><p id="status" role="status"></p></section></main>';

function reviewPacketApp(token) {
  const get = id => document.getElementById(id);
  const packet = JSON.parse(get("packet").textContent);
  for (const key of ["A", "B"]) get("label-" + key).textContent = packet.labels[key];
  if (packet.parentLabel) {
    get("parent").textContent = "리터치 작업의 시작 버전 · " + packet.parentLabel;
    get("parent").hidden = false;
  }
  if (token) {
    const follow = document.createElement("input"), label = document.createElement("label");
    follow.type = "checkbox";
    const status = document.createElement("span");
    status.setAttribute("role", "status");
    label.append(follow, " 담당자 위치 보기 · ", status);
    document.querySelector(".pair").before(label);
    const marker = document.createElement("span");
    marker.className = "pin";
    marker.style.cssText = "background:#124858;color:white;outline:3px solid #48efff;pointer-events:none";
    marker.textContent = "◎";
    marker.setAttribute("aria-label", "담당자 위치");
    let generation = 0, timer, expiry;
    const clear = message => {
      marker.remove();
      clearTimeout(expiry);
      if (status.textContent !== message) status.textContent = message;
    };
    const update = () => {
      const current = ++generation;
      clearTimeout(timer);
      clear(follow.checked ? "위치 대기 중" : "꺼짐");
      if (!follow.checked || document.hidden) return;
      const poll = async () => {
        try {
          const response = await fetch("/focus", {method:"POST", headers:{Authorization:"Bearer " + token},
            signal:AbortSignal.timeout(5000)});
          if (!response.ok) throw Error();
          const point = await response.json();
          if (current !== generation) return;
          if (!point) clear("위치 대기 중");
          else {
            const frame = document.querySelector('[data-pins="' + point.variant + '"]').parentElement;
            marker.style.left = point.x * 100 + "%";
            marker.style.top = point.y * 100 + "%";
            frame.append(marker);
            const message = "◎ 빌드 " + point.variant + " · 가로 " + Math.round(point.x*100) + "% 세로 " + Math.round(point.y*100) + "%";
            if (status.textContent !== message) status.textContent = message;
            clearTimeout(expiry);
            expiry = setTimeout(() => clear("위치 대기 중"), point.remaining);
          }
          timer = setTimeout(poll, 1200);
        } catch {
          if (current !== generation) return;
          follow.checked = false;
          clear("연결 또는 초대 상태를 확인하고 다시 켜세요.");
        }
      };
      void poll();
    };
    follow.onchange = update;
    document.addEventListener("visibilitychange", update);
    update();
  }
  if (packet.viewOnly) {
    document.querySelectorAll(".surface").forEach(button => { button.disabled=true; button.style.cursor="default"; });
    return;
  }
  const items = [];
  let variant = null;
  const field = axis => get(axis).value === "" ? NaN : Number(get(axis).value) / 100;
  const clamp = value => Math.max(0, Math.min(1, value));
  function newId() {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  }
  function addPin(frame, x, y, caption, pending) {
    const pin = document.createElement("span");
    pin.className = pending ? "pin pending" : "pin";
    pin.setAttribute("aria-hidden", "true");
    pin.style.left = x * 100 + "%";
    pin.style.top = y * 100 + "%";
    pin.textContent = caption;
    document.querySelector('[data-pins="' + frame + '"]').append(pin);
  }
  function redraw() {
    for (const holder of document.querySelectorAll(".pins")) holder.replaceChildren();
    get("items").replaceChildren();
    for (const [index, item] of items.entries()) {
      addPin(item.variant, item.x, item.y, String(index + 1), false);
      const row = document.createElement("li"), note = document.createElement("p"), remove = document.createElement("button");
      row.append(document.createTextNode(item.variant + " · " + packet.labels[item.variant] + " · " + item.author));
      note.textContent = item.notes;
      remove.type = "button";
      remove.textContent = "주석 삭제";
      remove.addEventListener("click", () => { items.splice(index, 1); redraw(); });
      row.append(note, remove);
      get("items").append(row);
    }
    if (variant && Number.isFinite(field("x")) && Number.isFinite(field("y"))) addPin(variant, clamp(field("x")), clamp(field("y")), "+", true);
    get("target").textContent = variant ? "빌드 " + variant + " · " + packet.labels[variant] : "프레임을 선택하세요";
    get("add").disabled = !variant || items.length >= packet.maxPins;
    get("download").disabled = !items.length;
  }
  for (const frame of document.querySelectorAll("[data-frame]")) {
    frame.addEventListener("click", event => {
      const box = frame.getBoundingClientRect();
      variant = frame.dataset.frame;
      get("x").value = (event.detail === 0 ? 50 : clamp((event.clientX - box.left) / box.width) * 100).toFixed(1);
      get("y").value = (event.detail === 0 ? 50 : clamp((event.clientY - box.top) / box.height) * 100).toFixed(1);
      redraw();
    });
  }
  for (const axis of ["x", "y"]) get(axis).addEventListener("input", redraw);
  get("review").addEventListener("submit", event => {
    event.preventDefault();
    const author = get("author").value.trim(), notes = get("note").value.trim();
    if (!variant || !author || !notes || items.length >= packet.maxPins) return;
    items.push({ requestId: newId(), variant, x: field("x"), y: field("y"), frameHash: packet.hashes[variant], author, notes });
    get("note").value = "";
    get("status").textContent = "주석 " + items.length + "건을 작성했습니다.";
    variant = null;
    redraw();
  });
  get("resume").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 128 * 1024) throw new Error("답장 파일은 128 KiB 이하여야 합니다.");
      const saved = JSON.parse(await file.text());
      if (["kind", "schema", "packetKey", "evidenceId"].some(key => saved?.[key] !== packet[key]))
        throw new Error("이 장면에서 내려받은 답장 파일을 선택하세요.");
      if (!Array.isArray(saved.items) || !saved.items.length || saved.items.length > packet.maxPins)
        throw new Error("답장 파일의 주석 개수를 확인하세요.");
      const pending = [];
      const ids = new Set();
      for (const row of saved.items) {
        if (!row || !["A", "B"].includes(row.variant) || row.frameHash !== packet.hashes[row.variant] ||
          ![row.x, row.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1) ||
          typeof row.requestId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(row.requestId) ||
          ids.has(row.requestId) || typeof row.author !== "string" || !row.author.trim() || row.author.length > 80 ||
          typeof row.notes !== "string" || !row.notes.trim() || row.notes.length > 1200)
          throw new Error("답장의 주석 내용이나 위치를 확인하세요.");
        ids.add(row.requestId);
        const { requestId, variant, x, y, frameHash, author, notes } = row;
        const item = { requestId, variant, x, y, frameHash, author, notes };
        const prior = items.find(entry => entry.requestId === requestId);
        if (!prior) pending.push(item);
        else if (Object.keys(item).some(key => item[key] !== prior[key])) throw new Error("같은 주석 번호에 다른 내용이 있습니다.");
      }
      if (items.length + pending.length > packet.maxPins) throw new Error("한 답장에 담을 수 있는 주석 수를 넘었습니다.");
      items.push(...pending);
      redraw();
      get("status").textContent = "답장에서 주석 " + pending.length + "건을 추가했습니다.";
    } catch (error) {
      get("status").textContent = error instanceof SyntaxError ? "올바른 답장 JSON 파일을 선택하세요." : error.message;
    }
  });
  if (token) {
    const share = document.createElement("button"), stop = document.createElement("button");
    share.type = stop.type = "button";
    share.textContent = "내 위치 30초 공유";
    stop.textContent = "내 위치 공유 취소";
    const result = document.createElement("p");
    result.setAttribute("role","status");
    get("add").after(share,stop,result);
    const publish = async clear => {
      const x=field("x"), y=field("y");
      if (!clear && (!variant || ![x,y].every(v=>Number.isFinite(v)&&v>=0&&v<=1))) {
        result.textContent="먼저 A/B 화면에서 위치를 고르세요.";
        return;
      }
      share.disabled=stop.disabled=true;
      try {
        const response=await fetch("/point",{method:"POST",headers:{Authorization:"Bearer "+token},
          body:JSON.stringify(clear ? null : {variant,x,y}),signal:AbortSignal.timeout(5000)});
        if(!response.ok) throw Error();
        result.textContent=clear ? "위치 공유를 취소했습니다." : "좌표를 공유했습니다. 담당자가 ‘검토자 위치 보기’를 켜면 30초 동안 볼 수 있습니다.";
      } catch { result.textContent="연결 또는 초대 상태를 확인하세요."; }
      finally {share.disabled=stop.disabled=false;}
    };
    share.onclick=()=>publish(false);
    stop.onclick=()=>publish(true);
    const send = document.createElement("button");
    send.type = "button";
    send.textContent = "검토 의견 보내기 · 1회";
    get("download").after(send); send.insertAdjacentText("afterend", " 보내면 표시 이름과 주석이 담당자 PC에 저장됩니다.");
    send.onclick = async () => {
      if (!items.length) { get("status").textContent = "주석을 먼저 추가하세요."; return; }
      send.disabled = true;
      const {kind, schema, packetKey, evidenceId} = packet;
      try {
        const response = await fetch("/reply", {method:"POST", headers:{Authorization:"Bearer " + token},
          body:JSON.stringify({kind,schema,packetKey,evidenceId,items})});
        if (!response.ok) throw Error();
        get("status").textContent = "담당자 수신함에 저장했습니다. 담당자가 가져오기 전까지 JSON 사본을 보관하세요.";
      } catch {
        send.disabled = false;
        get("status").textContent = "전송을 확인할 수 없습니다. 초대 상태를 확인하거나 JSON으로 전달하세요.";
      }
    };
  }
  get("download").addEventListener("click", () => {
    const { kind, schema, packetKey, evidenceId } = packet;
    const blob = new Blob([JSON.stringify({ kind, schema, packetKey, evidenceId, items }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob), link = document.createElement("a");
    link.href = url;
    link.download = "vision-engine-frame-reply-" + evidenceId.slice(0, 12) + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
}
