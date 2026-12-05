import { directStudioRequest } from "./request-security.mjs";
import { allocationRoster, getAllocation, getRunHistory, getSimpleRequestHistory, previewAllocation, saveAllocation, restoreAllocation } from "./subscription-allocation.mjs";
import { getSubscriptionStatus } from "./subscription-agents.mjs";

export function subscriptionAllocationPlugin() {
  return { name: "vision-subscription-allocation", configureServer(server) {
    server.middlewares.use("/api/subscription-allocation", (req, res) => {
      void (async () => {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        if (!directStudioRequest(req)) { res.statusCode = 403; res.end(JSON.stringify({ error: "이 PC에서만 배치 설정·실행 기록을 볼 수 있습니다." })); return; }
        try {
          if (req.method === "GET") {
            if (new URL(req.url || "/", "http://local").searchParams.get("view") === "connections") {
              const { codex, claude } = await getSubscriptionStatus({ maxAgeMs: 0 });
              res.end(JSON.stringify({ codex: codex.detail, claude: claude.detail,
                connected: { codex: codex.subscription, claude: claude.subscription } }));
              return;
            }
            const adapter = await import("./dev-provider.mjs");
            res.end(JSON.stringify({ config: getAllocation(), roster: allocationRoster(), history: getRunHistory(), simpleRequests: getSimpleRequestHistory(),
              connections: await getSubscriptionStatus(), local: await adapter.getLocalFallbackStatus() }));
            return;
          }
          if (req.method !== "POST") { res.statusCode = 405; res.end("{}"); return; }
          let raw = "";
          for await (const chunk of req) { raw += chunk; if (raw.length > 80_000) throw new Error("요청이 너무 큽니다."); }
          const body = JSON.parse(raw || "{}");
          let result;
          if (body.action === "preview") result = previewAllocation(body.config);
          else if (body.action === "apply") result = saveAllocation(body.config, body.revision);
          else if (body.action === "restore") result = restoreAllocation(body.revision);
          else throw new Error("지원하지 않는 배치 작업입니다.");
          res.end(JSON.stringify(result));
        } catch (error) {
          const conflict = error?.code === "ALLOCATION_REVISION_CONFLICT";
          res.statusCode = conflict ? 409 : 400;
          res.end(JSON.stringify({ error: String(error?.message || error).slice(0, 250), ...(conflict && { current: error.current }) }));
        }
      })();
    });
  } };
}
