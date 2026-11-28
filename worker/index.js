import { onRequestGet, onRequestPost } from "../functions/api/chat.js";
import { handleV402 } from "./v402.js";

export default {
  async fetch(request, env) {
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
    if (url.pathname === "/api/chat") {
      if (request.method === "GET") return onRequestGet({ request, env });
      if (request.method === "POST") return onRequestPost({ request, env });
      return new Response("Method not allowed", { status: 405 });
    }
    return env.ASSETS.fetch(request);
  },
};
