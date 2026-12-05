import { createServer } from "node:http";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import {
  readAsset,
  previewAssetFrameReply,
  frameInbox,
  frameAccessHistory,
} from "./asset-store.mjs";
import {
  reviewPacketKey,
  renderAssetReviewPacket,
  FRAME_REPLY_LIMIT,
} from "./asset-review-packet.mjs";

// Studio와 별개인 포트. 외부에는 관리 API나 프로젝트 경로를 제공하지 않는다.
const invites = new Map();
const digest = (token) => createHash("sha256").update(token).digest("hex");
let listening;
async function body(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw Error();
    chunks.push(part);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function listen() {
  const configured = process.env.VE_REVIEW_ORIGIN;
  const port = Number(process.env.VE_REVIEW_PORT || 0);
  if (
    configured &&
    (!configured.startsWith("https://") ||
      new URL(configured).origin !== configured ||
      !port)
  )
    throw Error("검토용 HTTPS 주소와 별도 포트를 확인하세요.");
  let origin;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    const deny = () => {
      res.statusCode = 403;
      res.end("유효한 검토 초대를 확인하세요.");
    };
    try {
      if (req.headers.host !== new URL(origin).host) return deny();
      if (req.method === "GET" && req.url === "/") {
        const nonce = randomBytes(24).toString("base64");
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'none'; form-action 'self'; base-uri 'none'; script-src 'nonce-" +
            nonce +
            "'"
        );
        return res.end(
          '<!doctype html><html lang="ko"><meta charset="utf-8"><title>빌드 검토 초대</title><form method="post" action="/packet"><input type="hidden" name="token"><button>초대받은 빌드 열기</button></form><script nonce="' +
            nonce +
            '">document.querySelector("input").value=location.hash.slice(1);history.replaceState(null,"","/")</script></html>'
        );
      }
      if (
        req.method !== "POST" ||
        req.headers.origin !== origin ||
        !["/packet", "/reply", "/focus", "/point"].includes(req.url)
      )
        return deny();
      const packet = req.url === "/packet";
      const token = packet
        ? new URLSearchParams(await body(req, 100)).get("token")
        : req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      if (!/^[0-9a-f]{64}$/.test(token || "")) return deny();
      const key = digest(token);
      const item = invites.get(key);
      if (!item || Date.now() >= item.expiresAt) return deny();
      if (item.permission !== "review" && !packet && req.url !== "/focus") return deny();
      if (req.url === "/point") {
        const data = JSON.parse(await body(req, 256));
        if (invites.get(key) !== item || Date.now() >= item.expiresAt)
          return deny();
        if (data === null) delete item.guestPoint;
        else {
          const { variant, x, y } = data;
          if (
            !["A", "B"].includes(variant) ||
            ![x, y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)
          )
            return deny();
          item.guestPoint = {
            variant,
            x,
            y,
            until: Math.min(Date.now() + 30000, item.expiresAt),
          };
        }
        return res.end("확인");
      }
      if (req.url === "/focus") {
        const remaining =
          Math.min(item.focus?.until ?? 0, item.expiresAt) - Date.now();
        res.setHeader("Content-Type", "application/json");
        return res.end(
          JSON.stringify(
            remaining > 0 ? { ...item.focus.point, remaining } : null
          )
        );
      }
      const raw = packet
        ? null
        : JSON.parse(await body(req, FRAME_REPLY_LIMIT));
      if (invites.get(key) !== item || Date.now() >= item.expiresAt)
        return deny();
      const record = readAsset(item.project, item.id);
      const evidence = record.buildEvidence?.find(
        (e) => e.id === item.evidenceId
      );
      if (!evidence || reviewPacketKey(record, evidence) !== item.packetKey)
        return deny();
      if (packet) {
        const { html, policy } = renderAssetReviewPacket(
          record,
          evidence,
          token,
          item.permission === "view"
        );
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Content-Security-Policy", policy);
        return res.end(html);
      }
      if (item.reply && JSON.stringify(item.reply) !== JSON.stringify(raw))
        return deny();
      previewAssetFrameReply(item.project, item.id, {
        evidenceId: item.evidenceId,
        reply: raw,
      });
      // 원격 답장의 부가 데이터나 중첩 객체를 관리 화면으로 전달하지 않는다.
      if (
        Object.keys(raw).some(
          (key) =>
            !["kind", "schema", "packetKey", "evidenceId", "items"].includes(
              key
            )
        ) ||
        raw.items.some((row) =>
          Object.entries(row).some(
            ([key, value]) =>
              ![
                "requestId",
                "variant",
                "x",
                "y",
                "frameHash",
                "author",
                "notes",
              ].includes(key) || !["string", "number"].includes(typeof value)
          )
        )
      )
        return deny();
      frameInbox(item.project, item.id, item.evidenceId, (saved) => {
        const previous = saved.find((row) => row.inviteId === item.inviteId);
        if (previous) {
          if (JSON.stringify(previous.reply) !== JSON.stringify(raw))
            throw Error();
          return saved;
        }
        return [
          ...saved,
          {
            inviteId: item.inviteId,
            label: item.label,
            receivedAt: Date.now(),
            reply: raw,
          },
        ];
      });
      item.reply = raw;
      res.end("수신 완료");
    } catch {
      deny();
    }
  });
  server.maxConnections = 32;
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  server.unref();
  origin = configured || "http://127.0.0.1:" + server.address().port;
  return origin;
}

export async function manageFrameInvites(project, id, evidenceId, input) {
  const owns = (item) =>
    item.project === project &&
    item.id === id &&
    item.evidenceId === evidenceId;
  const { command } = input;
  let historyError;
  const revoke = item => {
    if (item.expiresAt <= Date.now()) return;
    item.expiresAt = 0;
    try {
      frameAccessHistory(project,id,evidenceId,rows=>rows.map(row=>
        row.inviteId===item.inviteId ? {...row, revokedAt:Date.now()} : row));
    } catch { historyError="접근은 철회했지만 철회 시각을 기록하지 못했습니다."; }
  };
  if (command === "guest-point") {
    const item = [...invites.values()].find(
      (row) => owns(row) && row.inviteId === input.inviteId
    );
    const active = !!item && item.expiresAt > Date.now();
    return {
      active,
      point:
        active && item.guestPoint?.until > Date.now() ? item.guestPoint : null,
    };
  }
  let link;
  if (command === "create") {
    const permission = input.permission === undefined ? "review" : input.permission;
    if (!["view", "review"].includes(permission)) throw Error("초대 권한을 확인하세요.");
    const label = String(input.label || "").trim();
    if (!label || label.length > 60 || input.confirmed !== true)
      throw Error("검토자 이름과 공유 범위를 확인하세요.");
    const record = readAsset(project, id),
      evidence = record.buildEvidence?.find((e) => e.id === evidenceId);
    if (!evidence) throw Error("빌드 기록이 없습니다.");
    listening ??= listen().catch((error) => {
      listening = undefined;
      throw error;
    });
    const origin = await listening;
    for (const [key, item] of invites)
      if (item.expiresAt <= Date.now()) invites.delete(key);
    if (frameInbox(project, id, evidenceId).length >= 64)
      throw Error("받은 답장을 먼저 정리하세요.");
    if (invites.size >= 64) throw Error("기존 초대를 정리하세요.");
    const token = randomBytes(32).toString("hex");
    const inviteId = randomUUID();
    const createdAt=Date.now(), expiresAt=createdAt+3600000;
    const live=new Set([...invites.values()].filter(owns).map(item=>item.inviteId));
    frameAccessHistory(project,id,evidenceId,rows=>{
      if(rows.length===200) rows.splice(rows.findIndex(row=>!live.has(row.inviteId)),1);
      return [...rows,{inviteId,label,permission,createdAt,expiresAt}];
    });
    invites.set(digest(token), {
      project,
      id,
      evidenceId,
      label,
      permission,
      inviteId,
      packetKey: reviewPacketKey(record, evidence),
      expiresAt,
    });
    link = { inviteId, url: origin + "/#" + token };
  } else if (command !== "list") {
    const entry = [...invites].find(
      ([, item]) => owns(item) && item.inviteId === input.inviteId
    );
    if (command === "focus" && entry && entry[1].expiresAt > Date.now()) {
      const { variant, x, y } = input.point || {};
      if (
        !["A", "B"].includes(variant) ||
        ![x, y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)
      )
        throw Error("A/B 화면에서 위치를 선택하세요.");
      const record = readAsset(project, id);
      const evidence = record.buildEvidence?.find((e) => e.id === evidenceId);
      if (!evidence || reviewPacketKey(record, evidence) !== entry[1].packetKey)
        throw Error("빌드가 달라졌습니다. 다시 초대하세요.");
      entry[1].focus = { point: { variant, x, y }, until: Date.now() + 30000 };
    } else if (command === "clear-focus" && entry) delete entry[1].focus;
    else if (command === "revoke" && entry) revoke(entry[1]);
    else if (command === "remove" && input.confirmed === true) {
      frameInbox(project, id, evidenceId, (saved) => {
        if (!entry && !saved.some((row) => row.inviteId === input.inviteId))
          throw Error("초대가 없습니다.");
        return saved.filter((row) => row.inviteId !== input.inviteId);
      });
      if (entry) { revoke(entry[1]); invites.delete(entry[0]); }
    } else throw Error("초대 작업을 확인하세요.");
  }
  const rows = new Map(
    frameInbox(project, id, evidenceId).map(
      ({ inviteId, label, receivedAt, reply, restoredFrom, imported }) => [
        inviteId,
        {
          inviteId,
          label,
          receivedAt,
          reply,
          restoredFrom,
          imported,
          expiresAt: 0,
        },
      ]
    )
  );
  for (const item of invites.values())
    if (owns(item)) {
      const { inviteId, label, expiresAt } = item;
      rows.set(inviteId, {
        ...rows.get(inviteId),
        inviteId,
        label,
        expiresAt,
        permission: item.permission,
        focusUntil: item.focus?.until,
      });
    }
  let history=[];
  try {
    history=frameAccessHistory(project,id,evidenceId).reverse().map(({inviteId,label,permission,createdAt,expiresAt,revokedAt})=>({
      inviteId,label,permission,createdAt,expiresAt,revokedAt,
      active:(rows.get(inviteId)?.expiresAt ?? 0)>Date.now()
    }));
  } catch { historyError ||= "초대 이력을 읽을 수 없습니다. 프로젝트 백업을 확인하세요."; }
  return { link, invites: [...rows.values()],history,historyError };
}
