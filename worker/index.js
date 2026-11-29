import { onRequestGet, onRequestPost } from "../functions/api/chat.js";
import { handleV402 } from "./v402.js";
import { handleCall, probeAll } from "./call.js";
import { handleRouter } from "./router.js";
import { runAgent, agentPending } from "./agent.js";
import { handleLaunch } from "./launch.js";
import { holderFromRequest } from "./holder.js";

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runAgent(env).then((r) => console.log(JSON.stringify(r))).catch((e) => console.error("agent", e.message)));
    ctx.waitUntil(probeAll(env).catch((e) => console.error("call probe", e.message)));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === "/murmur" || url.pathname === "/murmur/") {
      url.pathname = "/veilnet";
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === "/api/v402" || url.pathname.startsWith("/api/v402/")) return handleV402(request, env, url.pathname);
    if (url.pathname === "/api/call" || url.pathname.startsWith("/api/call/")) return handleCall(request, env, url.pathname);
    if (url.pathname === "/api/router" || url.pathname.startsWith("/api/router/")) return handleRouter(request, env, ctx, url.pathname);
    if (url.pathname.startsWith("/api/launch/")) return handleLaunch(request, url.pathname);
    if (url.pathname === "/api/agent") {
      ctx.waitUntil(runAgent(env).catch((e) => console.error("agent", e.message)));
      const p = await agentPending(env).catch(() => null);
      return new Response(JSON.stringify({ pending: p ? p.raw : null }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/chat") {
      const holder = await holderFromRequest(request, env).catch(() => null);
      if (request.method === "GET") return onRequestGet({ request, env, holder });
      if (request.method === "POST") return onRequestPost({ request, env, holder });
      return new Response("Method not allowed", { status: 405 });
    }
    return env.ASSETS.fetch(request);
  },
};
