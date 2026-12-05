import { directStudioRequest } from "./request-security.mjs";
import { approvedHandoffPacket, previewHandoff, saveHandoff, readHandoff, listHandoffs, updateHandoff, reviewHandoff, approveHandoff, handoffGoalSeed, meetingHandoffBlocks, applyHandoffAnalysis, attachHandoffImage } from "./handoff-store.mjs";
import { prepareHandoffImage } from "./handoff-image.mjs";
import { approvedHandoffItems, inspectHandoffStoreLock, recoverHandoffStoreLock } from "./handoff-store.mjs";
import { previewHandoffAnalysis, analyzeHandoff, cancelHandoffAnalysis, recoverHandoffAnalysis } from "./handoff-analysis.mjs";
import { fetchSharedConversation } from "./handoff-link.mjs";

import path from "node:path";
import { writeVaultNote } from "./goal-context.mjs";

import { handoffKinds as kindLabels } from "../shared/handoff-kinds.mjs";

function approvedNote(record) {
  const literal = text => text.split("\n").map(line => "    " + line).join("\n");
  const lines = ["# 승인된 개발 인수인계", "", literal([record.source.title, "프로젝트 · " + record.project,
    "인수인계 · " + record.id, "개정 · " + record.revision, "원문 SHA-256 · " + record.source.originalHash].join("\n")),
    "", "구현·테스트 주장의 실행 여부는 별도 검증이 필요합니다.", ""];
  for (const item of record.items.filter(item => record.approvedIds.includes(item.id))) {
    lines.push("## " + kindLabels[item.kind], "", literal([item.text,
      "출처 · " + item.source.messageId + " · 줄 " + item.source.line + " · " + item.id,
      ...(item.source.attachmentIds || []).map(id => "참조 첨부 · " + id)].join("\n")), "");
  }
  return lines.join("\n");
}

export function handoffApiPlugin({ resolveVault = () => null } = {}) {
  return { name: "vision-engine-handoffs", configureServer(server) {
    server.middlewares.use("/api/handoffs", (req, res) => {
      void (async () => {
        res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("Cache-Control", "no-store");
        const reply = (status, value) => { res.statusCode = status; res.end(JSON.stringify(value)); };
        try {
          if (!directStudioRequest(req)) return reply(403, { ok: false, error: "대화 원문은 이 PC에서만 열고 저장할 수 있습니다." });
          const url = new URL(req.url || "/", "http://local");
          if (url.pathname !== "/") return reply(404, { ok: false, error: "인수인계 API 경로를 확인하세요." });
          const project = url.searchParams.get("project") || "";
          const id = url.searchParams.get("id");
          if (req.method === "GET") {
            if (url.searchParams.has("meeting")) {
              const blocks = meetingHandoffBlocks(project, url.searchParams.get("meeting"), Number(url.searchParams.get("revision")));
              return reply(200, { ok: true, blocks });
            }
            if (id) return reply(200, { ok: true, record: readHandoff(project, id) });
            return reply(200, { ok: true, records: listHandoffs(project).map(r => ({ id: r.id, revision: r.revision, status: r.status, title: r.source.title, updatedAt: r.updatedAt, itemCount: r.items.length })) });
          }
          if (req.method !== "POST") return reply(405, { ok: false, error: "GET 또는 POST만 지원합니다." });
          const input = await new Promise((resolve, reject) => {
            let body = "", length = 0, exceeded = false;
            req.setEncoding("utf8");
            req.on("data", chunk => { length += Buffer.byteLength(chunk); if (length > 2 * 1024 * 1024) { exceeded = true; body = ""; reject(new Error("가져오기 요청은 2 MiB 이하여야 합니다.")); } else if (!exceeded) body += chunk; });
            req.on("end", () => { if (exceeded) return; try { resolve(JSON.parse(body)); } catch { reject(new Error("올바른 JSON 요청이 필요합니다.")); } });
            req.on("error", reject); req.on("aborted", () => reject(new Error("요청이 중단되었습니다.")));
          });
          switch (input?.action) {
            case "read-public-link": {
              listHandoffs(project); // 실제 프로젝트 확인. 조회만으로 원문·초안을 저장하지 않는다.
              const controller = new AbortController();
              const cancel = () => { if (!res.writableEnded) controller.abort(); };
              res.on("close", cancel);
              try { return reply(200, {ok:true,shared:await fetchSharedConversation(input,{signal:controller.signal})}); }
              finally {res.off("close",cancel);}
            }
            case "inspect-store-lock": return reply(200, { ok: true, lock: inspectHandoffStoreLock(project) });
            case "recover-store-lock": return reply(200, { ok: true, ...recoverHandoffStoreLock(project, input.expectedHash, input.confirmed) });
            case "image-preview": {
              const record = readHandoff(project, input.id);
              if (record.revision !== input.revision || record.status !== "draft" || record.analysis?.status === "running") throw new Error("현재 미승인 초안을 다시 확인하세요.");
              return reply(200, { ok: true, imagePreview: await prepareHandoffImage(input.image, record.source.messages) });
            }
            case "attach-image": return reply(200, { ok: true, ...await attachHandoffImage(project, input.id, input.revision, input.image, input.consent) });
            case "analysis-preview": return reply(200, { ok: true, analysisPreview: previewHandoffAnalysis(project, input.id, input.revision, input) });
            case "analyze": return reply(200, { ok: true, record: await analyzeHandoff(project, input.id, input.revision, input) });
            case "cancel-analysis": return reply(200, { ok: true, ...cancelHandoffAnalysis(project, input.id) });
            case "recover-analysis": return reply(200, { ok: true, record: recoverHandoffAnalysis(project, input.id, input.revision, input.confirmed) });
            case "apply-analysis": return reply(200, { ok: true, record: applyHandoffAnalysis(project, input.id, input.revision, input.jobId, input.confirmed) });
            case "approved-packet": return reply(200, { ok: true, packet: approvedHandoffPacket(project, input.id, input.revision) });
            case "approved-note": {
              const record = readHandoff(project, input.id);
              if (record.status !== "approved" || record.revision !== input.revision) return reply(409, { ok: false, error: "승인된 최신 인계 기록을 다시 여세요." });
              const checked = approvedHandoffItems(project,{id:record.id,revision:record.revision,
                originalHash:record.source.originalHash,itemIds:record.approvedIds});
              const markdown = approvedNote({...checked.record,items:checked.items});
              if (input.compare === true) {
                const compact = [
                  record.id+" r"+record.revision+" · 참고용. 실행·테스트 미검증. 첨부 제외.",
                  ...checked.items.map(item => JSON.stringify([item.id,kindLabels[item.kind],
                    ...(item.key ? [item.key] : []),item.text]))
                ].join("\n");
                return reply(200, {ok:true,markdown,compact});
              }
              if (input.vault !== true) return reply(200, { ok: true, markdown });
              const vault = resolveVault();
              if (!vault) return reply(400, { ok: false, error: "연결된 옵시디안 볼트가 없습니다. Markdown 파일로 저장할 수 있습니다." });
              const target = path.join(vault, "VisionEngine", project, "handoffs", record.id + "-r" + record.revision + ".md");
              return reply(200, { ok: true, ...writeVaultNote(target, markdown) });
            }
            case "goal-draft": return reply(200, { ok: true, seed: handoffGoalSeed(project, input.id, input.revision) });
            case "preview": return reply(200, { ok: true, preview: previewHandoff(input.source) });
            case "import": return reply(200, { ok: true, ...saveHandoff(project, input.source, input.consent) });
            case "update": return reply(200, { ok: true, record: updateHandoff(project, input.id, input.revision, input.items) });
            case "review": return reply(200, { ok: true, review: reviewHandoff(project, input.id, input.fullDocument) });
            case "approve": return reply(200, { ok: true, record: approveHandoff(project, input.id, input.revision, input.approval) });
            default: return reply(400, { ok: false, error: "지원하지 않는 인수인계 작업입니다." });
          }
        } catch (error) { reply(error.code === "HANDOFF_CONFLICT" || error.code === "HANDOFF_BUSY" ? 409 : error.code === "HANDOFF_NOT_FOUND" ? 404 : 400, { ok: false, error: String(error.message || error).slice(0, 400) }); }
      })();
    });
  } };
}
