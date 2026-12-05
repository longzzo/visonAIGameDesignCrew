import {inspectPsdLayers} from "./psd-layers.mjs";
import { directStudioRequest } from "./request-security.mjs";
import { manageFrameInvites } from "./frame-invites.mjs";
import { createHash } from "node:crypto";
import { reviewAssetMesh } from "./asset-store.mjs";
import { createAsset, readAsset, listAssetSummaries, addAssetImage, copyGalleryAsset, approveAsset, addRetouchComment, rejectAssetRetouch, attachAssetSource, addAssetBuildEvidence, addAssetFrameReview, resolveAssetFrameReview,
  previewAssetFrameReply, importAssetFrameReply } from "./asset-store.mjs";
import { swapPrefab } from './asset-prefab-swap.mjs';
import { browsePrefabTargets, selectPrefabTarget, inspectTransferredMesh, inspectTransferredAsset, previewAssetTransfer, transferAssetToUnity } from "./asset-unity.mjs";
import { checkComfy, previewComfyGeneration, startComfyGeneration, collectComfyGeneration, abandonComfyGeneration } from "./asset-comfy.mjs";
import { previewAssetUnitySettings, applyAssetUnitySettings } from "./asset-unity-settings.mjs";
import { FRAME_REPLY_LIMIT, renderAssetReviewPacket } from "./asset-review-packet.mjs";



export function assetApiPlugin() {
  return { name: "vision-engine-asset-pipeline", configureServer(server) {
    server.middlewares.use("/api/asset-pipeline", (req, res) => {
      void (async () => {
        res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("Cache-Control", "no-store");
        const reply = (status, value) => {
          res.statusCode = status;
          if (value.record?.editableSources) {
            const editableSources = value.record.editableSources.map(({ base64, psd: _, ...metadata }) =>
              metadata.name.toLowerCase().endsWith(".psd") ? {...metadata,psd:inspectPsdLayers(Buffer.from(base64,"base64"))} : metadata);
            value = { ...value, record: { ...value.record, editableSources } };
          }
          if (value.record?.buildEvidence) {
            const buildEvidence = value.record.buildEvidence.map(({ frames, ...metadata }) => metadata);
            value = { ...value, record: { ...value.record, buildEvidence } };
          }
          res.end(JSON.stringify(value));
        };
        try {
          if (!directStudioRequest(req)) return reply(403, { ok: false, error: "에셋 제작 검토는 이 PC에서만 사용할 수 있습니다." });
          const url = new URL(req.url || "/", "http://local"), project = url.searchParams.get("project") || "";
          if (url.pathname !== "/") return reply(404, { ok: false, error: "에셋 API 경로를 확인하세요." });
          if (req.method === "GET") {
            const id = url.searchParams.get("id");
            if (url.searchParams.get("view") === "revision") {
              const [summary] = listAssetSummaries(project, id);
              return summary ? reply(200, { ok: true, revision: summary.revision }) : reply(404, { ok: false, error: "에셋을 찾을 수 없습니다." });
            }
            const evidenceId = url.searchParams.get("build");
            if (evidenceId !== null) {
              const record = id ? readAsset(project, id) : null;
              const evidence = record?.buildEvidence?.find(entry => entry.id === evidenceId);
              if (!evidence) return reply(404, { ok: false, error: "Windows 빌드 결과를 찾을 수 없습니다." });
              const view = url.searchParams.get("view");
              if (view === "report") return reply(200, evidence.report);
              if (view === "reviews") return reply(200, { ok: true, revision: record.revision, reviews: (record.frameReviews ?? []).filter(item => item.evidenceId === evidenceId) });
              if (view === "review-packet") {
                const { html, policy } = renderAssetReviewPacket(record, evidence);
                res.setHeader("Content-Type", "text/html; charset=utf-8");
                res.setHeader("Content-Disposition", `attachment; filename="vision-engine-frame-review-${evidenceId.slice(0, 12)}.html"`);
                res.setHeader("Content-Security-Policy", policy);
                res.setHeader("X-Content-Type-Options", "nosniff");
                return res.end(html);
              }
              if (!["A", "B", "restored"].includes(view)) return reply(400, { ok: false, error: "보고서 또는 캡처를 선택하세요." });
              const bytes = Buffer.from(evidence.frames[view === "restored" ? "A" : view], "base64");
              const run = view === "restored" ? "Run-Restore-A" : "Run-" + view;
              if (createHash("sha256").update(bytes).digest("hex") !== evidence.report.runs[run]?.screenshotSha256) {
                return reply(409, { ok: false, error: "보관된 캡처와 선택한 실행 기록의 SHA-256이 다릅니다." });
              }
              res.setHeader("Content-Type", "image/png");
              if (url.searchParams.get("download") === "1") {
                res.setHeader("Content-Disposition", `attachment; filename="vision-engine-${evidence.id.slice(0, 12)}-${run}.png"`);
              }
              res.setHeader("Content-Length", bytes.length);
              res.setHeader("X-Content-Type-Options", "nosniff");
              return res.end(bytes);
            }
            const candidateId = url.searchParams.get("source");
            if (candidateId !== null) {
              const source = id && readAsset(project, id).editableSources?.find(entry => entry.candidateId === candidateId);
              if (!source) return reply(404, { ok: false, error: "리터치 버전에 연결된 편집 원본이 없습니다." });
              const filename = encodeURIComponent(source.name).replace(/[!'()*]/g, char => "%" + char.charCodeAt(0).toString(16));
              res.setHeader("Content-Type", "application/octet-stream");
              res.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" + filename);
              res.setHeader("Content-Length", source.bytes);
              res.setHeader("X-Content-Type-Options", "nosniff");
              return res.end(Buffer.from(source.base64, "base64"));
            }
            return reply(200, id ? { ok: true, record: readAsset(project, id) } : { ok: true, records: listAssetSummaries(project) });
          }
          if (req.method !== "POST") return reply(405, { ok: false, error: "GET·POST만 지원합니다." });
          const input = await new Promise((resolve, reject) => {
            let body = "", length = 0, exceeded = false;
            req.setEncoding("utf8");
            req.on("data", chunk => { length += Buffer.byteLength(chunk); if (length > 6 * 1024 * 1024) { exceeded = true; body = ""; reject(new Error("에셋 업로드 요청은 6 MiB 이하여야 합니다.")); } else if (!exceeded) body += chunk; });
            req.on("end", () => { if (exceeded) return; try { resolve(JSON.parse(body)); } catch { reject(new Error("올바른 JSON이 필요합니다.")); } });
            req.on("error", reject); req.on("aborted", () => reject(new Error("업로드 중단")));
          });
          switch (input?.action) {
            case "frame-invites":
              if (!/^application\/json(?:$|;)/i.test(req.headers["content-type"] ?? "")) return reply(403, { ok:false });
              return reply(200, {ok:true, ...await manageFrameInvites(project,url.searchParams.get("id"),url.searchParams.get("build"),input)});
            case "compare-local-art": {
              if (!/^application\/json(?:$|;)/i.test(req.headers["content-type"] ?? ""))
                return reply(403, { ok: false, error: "현재 앱에서 시안 비교를 요청하세요." });
              const record = readAsset(project, input.id);
              const after = record.candidates.find(image => image.id === input.candidateId);
              const before = record.candidates.find(image => image.id === after?.retouch?.parentId);
              if (!before || !after) return reply(400, { ok: false, error: "기준 시안이 있는 리터치 버전을 선택하세요." });
              const controller = new AbortController();
              res.on("close", () => { if (!res.writableEnded) controller.abort(); });
              const { createCanvas, loadImage } = await import("@napi-rs/canvas");
              const panel = 512;
              const sheet = createCanvas(2 * panel, panel), ctx = sheet.getContext("2d");
              ctx.fillStyle = "#808080";
              ctx.fillRect(0, 0, sheet.width, sheet.height);
              const scale = panel / Math.max(before.raster.width, before.raster.height, after.raster.width, after.raster.height);
              for (const [index, source] of [before, after].entries()) {
                const image = await loadImage(Buffer.from(source.base64, "base64"));
                const w = image.width * scale, h = image.height * scale;
                ctx.drawImage(image, index * panel + (panel - w) / 2, (panel - h) / 2, w, h);
              }
              const { compareLocalArt } = await import("./dev-provider.mjs");
              const result = await compareLocalArt({ mime: "image/png", data: sheet.toBuffer("image/png").toString("base64") }, controller.signal);
              return reply(200, { ok: true, text: result.final, model: result.actualModel || result.model });
            }
            case "comfy-check": return reply(200, { ok: true, catalog: await checkComfy(input.port) });
            case "comfy-preview": return reply(200, { ok: true, preview: previewComfyGeneration(project, input.id, input.revision, input) });
            case "comfy-start": return reply(200, { ok: true, record: await startComfyGeneration(project, input.id, input.revision, input) });
            case "comfy-collect": return reply(200, { ok: true, ...await collectComfyGeneration(project, input.id, input.revision) });
            case "comfy-abandon": return reply(200, { ok: true, record: abandonComfyGeneration(project, input.id, input.revision, input) });
            case "unity-prefab-apply":
            case "unity-prefab-restore": {
              const record = await swapPrefab(project, input.id, input.revision, input, input.action === "unity-prefab-restore");
              return reply(200, { ok: true, record });
            }
            case "unity-prefab-browse": return reply(200, { ok: true, ...await browsePrefabTargets(project, input.id, input.revision, input) });
            case "unity-prefab-select": return reply(200, { ok: true, record: selectPrefabTarget(project, input.id, input.revision, input) });
            case "unity-mesh-inspect": return reply(200, { ok: true, file: inspectTransferredMesh(project, input.id, input.revision, input.workdir) });
            case "unity-file-inspect": {
              const { workdir, imagePath, files, guid, metaHash } = inspectTransferredAsset(project, input.id, input.revision, input.workdir);
              return reply(200, { ok: true, file: { workdir, imagePath, sha256: files[0].sha256, guid, metaHash } });
            }
            case "unity-preview": return reply(200, { ok: true, preview: previewAssetTransfer(project, input.id, input.revision, input.workdir, input.includeMesh === true) });
            case "unity-transfer": return reply(200, { ok: true, ...transferAssetToUnity(project, input.id, input.revision, input) });
            case "unity-settings-preview": return reply(200, { ok: true, preview: await previewAssetUnitySettings(project, input.id, input.revision, input) });
            case "unity-settings-apply": return reply(200, { ok: true, ...await applyAssetUnitySettings(project, input.id, input.revision, input) });
            case "create": return reply(200, { ok: true, record: createAsset(project, input.spec) });
            case "add-retouch":
            case "add-image": return reply(200, { ok: true, ...await addAssetImage(project, input.id, input.revision, input) });
            case "copy-gallery": return reply(200, { ok: true, ...await copyGalleryAsset(project, input.id, input.revision, input) });
            case "add-frame-review": return reply(200, { ok: true, ...addAssetFrameReview(project, input.id, input) });
            case "resolve-frame-review": return reply(200, { ok: true, ...resolveAssetFrameReview(project, input.id, input) });
            case "preview-frame-reply":
            case "import-frame-reply": {
              if (!/^application\/json(?:$|;)/i.test(req.headers["content-type"] ?? "")) {
                return reply(403, { ok: false, error: "현재 앱에서 JSON 답장을 가져오세요." });
              }
              const encoded = JSON.stringify(input.reply);
              if (!encoded || Buffer.byteLength(encoded) > FRAME_REPLY_LIMIT) return reply(413, { ok: false, error: "답장 JSON은 128 KiB 이하여야 합니다." });
              const id = input.id ?? url.searchParams.get("id");
              if (input.action === "preview-frame-reply") return reply(200, { ok: true, preview: previewAssetFrameReply(project, id, input) });
              return reply(200, { ok: true, ...importAssetFrameReply(project, id, input) });
            }
            case "add-build-evidence": return reply(200, { ok: true, ...await addAssetBuildEvidence(project, input.id, input.revision, input) });
            case "attach-source": return reply(200, { ok: true, ...attachAssetSource(project, input.id, input.revision, input) });
            case "retouch-comment": return reply(200, { ok: true, record: addRetouchComment(project, input.id, input.revision, input) });
            case "review-mesh": return reply(200, { ok: true, record: reviewAssetMesh(project, input.id, input.revision, input) });
            case "reject-retouch": return reply(200, { ok: true, record: rejectAssetRetouch(project, input.id, input.revision, input) });
            case "restore-version":
            case "approve": return reply(200, { ok: true, record: await approveAsset(project, input.id, input.revision, input) });
            default: return reply(400, { ok: false, error: "지원하지 않는 에셋 작업입니다." });
          }
        } catch (error) {
          const status = error.code === "ASSET_REVISION_CONFLICT" ? 409 : 400;
          reply(status, { ok: false, error: String(error.message || error).slice(0, 500) });
        }
      })();
    });
  } };
}
