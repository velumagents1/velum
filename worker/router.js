// Velum Router: OpenAI-compatible LLM endpoint. Wallets get a key by signature. Usage is paid from
// daily Compute (from $VELUM active stake in VelumStaking) first, then a prepaid USDC balance topped up via Call.
//   POST /api/router/v1/keys              { address, issued, signature } -> { key } (rotates the old key)
//   GET  /api/router/v1/me                Bearer key -> compute, used, balance
//   GET  /api/router/v1/models            OpenAI-style model list with prices
//   POST /api/router/v1/chat/completions  Bearer key, OpenAI body, stream supported
//   POST /api/router/topup?amount=1       x402 (Call) USDC payment -> prepaid balance of the payer
import { getAddress, verifyMessage, Interface } from "ethers";
import { rpc } from "./v402.js";
import { verify, settle, requirements, decodeHeader, useRpc } from "./call.js";

const STAKING = "0xD918fdabb29aB58dbC533769B622b5f856d8C21e";
const RPC = "https://rpc.elysium.kinetiq.xyz";
const UNIT = 100_000n * 10n ** 18n;          // per 100k $VELUM staked
const PER_UNIT = 10_000n;                    // 0.01 USDC of Compute per day
const MAX_DAILY = 1_000_000n;                // 1 USDC per day per wallet
const MARKUP_BPS = 11_000n;                  // OpenRouter cost + 10%
const TOPUPS = { 1: 1_000_000n, 5: 5_000_000n, 20: 20_000_000n };
const MAX_TOKENS = 4096, DEFAULT_TOKENS = 1024;
export const MODELS = {
  "meta-llama/llama-3.3-70b-instruct": "Llama 3.3 70B",
  "deepseek/deepseek-v3.2": "DeepSeek V3.2",
  "qwen/qwen3-235b-a22b-2507": "Qwen3 235B",
  "openai/gpt-4o-mini": "GPT-4o mini",
  "openai/gpt-oss-120b": "gpt-oss-120b",
};
const STAKE_I = new Interface(["function activeStake(address) view returns (uint256)"]);
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type,x-payment", "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-expose-headers": "x-payment-response" };
const json = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS, ...h } });
const oaiError = (message, status, type = "invalid_request_error", extra = {}) => json({ error: { message, type, code: status, ...extra } }, status);
const day = () => new Date().toISOString().slice(0, 10);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const big = async (env, k) => BigInt((await env.RL.get(k)) || "0");
export const keyMessage = (address, issued) => `Velum Router key\n\nAddress: ${address}\nIssued: ${issued}`;

async function stakeOf(env, addr) {
  const c = await env.RL.get("rs:" + addr);
  if (c !== null) return BigInt(c);
  const r = await rpc(RPC, "eth_call", [{ to: STAKING, data: STAKE_I.encodeFunctionData("activeStake", [addr]) }, "latest"], 3);
  if (!r.result || r.result === "0x") return 0n;
  const v = BigInt(r.result);
  await env.RL.put("rs:" + addr, v.toString(), { expirationTtl: 600 });
  return v;
}
const computeFor = (stake) => { const c = (stake / UNIT) * PER_UNIT; return c > MAX_DAILY ? MAX_DAILY : c; };

async function account(env, addr) {
  const [stake, used, balance] = await Promise.all([stakeOf(env, addr), big(env, `ru:${addr}:${day()}`), big(env, "rb:" + addr)]);
  const compute = computeFor(stake);
  const left = compute > used ? compute - used : 0n;
  return { address: addr, stake, compute, used, left, balance, available: left + balance };
}
async function charge(env, addr, cost) {
  const a = await account(env, addr);
  const fromCompute = cost < a.left ? cost : a.left;
  const fromBalance = cost - fromCompute;
  if (fromCompute) await env.RL.put(`ru:${addr}:${day()}`, (a.used + fromCompute).toString(), { expirationTtl: 172800 });
  if (fromBalance) await env.RL.put("rb:" + addr, (a.balance > fromBalance ? a.balance - fromBalance : 0n).toString());
}
const view = (a) => ({ address: a.address, stake: a.stake.toString(), computeDaily: a.compute.toString(), computeUsed: a.used.toString(), computeLeft: a.left.toString(), balance: a.balance.toString(), available: a.available.toString(), unit: "USDC base units (6 decimals)" });

async function auth(request, env) {
  const m = /^Bearer\s+(vr_[0-9a-f]{48})$/i.exec(request.headers.get("authorization") || "");
  if (!m) return null;
  return env.RL.get("rk:" + (await sha(m[1])));
}

async function prices(env) {
  const c = await env.RL.get("rp:models", "json");
  if (c) return c;
  const r = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(6000) }).then((x) => x.json()).catch(() => null);
  const out = {};
  for (const m of r?.data || []) if (MODELS[m.id]) out[m.id] = { prompt: Number(m.pricing.prompt), completion: Number(m.pricing.completion), context: m.context_length };
  if (Object.keys(out).length) await env.RL.put("rp:models", JSON.stringify(out), { expirationTtl: 3600 });
  return out;
}
// USD per token -> USDC base units, with markup, rounded up.
const toUnits = (usd) => (BigInt(Math.ceil(usd * 1e6 * 1e4)) * MARKUP_BPS) / 10n ** 8n + 1n;

async function newKey(request, env) {
  let b;
  try { b = await request.json(); } catch { return json({ error: "Bad JSON" }, 400); }
  let addr;
  try { addr = getAddress(b.address); } catch { return json({ error: "Bad address" }, 400); }
  const t = Date.parse(b.issued);
  if (!Number.isFinite(t) || Math.abs(Date.now() - t) > 600_000) return json({ error: "Signature expired, sign again" }, 400);
  let who;
  try { who = verifyMessage(keyMessage(addr, b.issued), b.signature); } catch { return json({ error: "Bad signature" }, 400); }
  if (who !== addr) return json({ error: "Signature does not match the address" }, 401);
  const last = Number((await env.RL.get("rn:" + addr)) || 0);
  if (t <= last) return json({ error: "This signature was already used, sign again" }, 400);
  const raw = crypto.getRandomValues(new Uint8Array(24));
  const key = "vr_" + hex(raw);
  const h = await sha(key);
  const old = await env.RL.get("ra:" + addr);
  if (old) await env.RL.delete("rk:" + old);
  await Promise.all([env.RL.put("rk:" + h, addr), env.RL.put("ra:" + addr, h), env.RL.put("rn:" + addr, String(t))]);
  return json({ key, address: addr, note: "Shown once. Creating a new key revokes this one." });
}

async function topup(request, env) {
  const amount = Number(new URL(request.url).searchParams.get("amount") || 1);
  const price = TOPUPS[amount];
  if (!price) return json({ error: "amount must be 1, 5 or 20 (USDC)" }, 400);
  const origin = new URL(request.url).origin;
  const req = requirements({ price, payTo: env.V402_PAYTO, origin, resource: `${origin}/api/router/topup?amount=${amount}`, description: `Velum Router credit: ${amount} USDC` });
  const header = request.headers.get("x-payment");
  if (!header) return json({ x402Version: 1, error: "X-PAYMENT header is required", accepts: [req] }, 402);
  const p = decodeHeader(header);
  const v = await verify(env, p, req);
  if (!v.isValid) return json({ x402Version: 1, error: v.invalidReason, accepts: [req] }, v.busy ? 503 : 402);
  const s = await settle(env, p, req);
  if (!s.success) return json({ x402Version: 1, error: s.errorReason, transaction: s.transaction, accepts: [req] }, s.busy ? 503 : 402);
  const addr = getAddress(v.payer);
  const done = "rt:" + s.transaction;
  if (!(await env.RL.get(done))) {
    await env.RL.put("rb:" + addr, ((await big(env, "rb:" + addr)) + price).toString());
    await env.RL.put(done, "1", { expirationTtl: 31536000 });
  }
  return json({ credited: price.toString(), ...view(await account(env, addr)) }, 200, { "x-payment-response": btoa(JSON.stringify(s)) });
}

// Reads the SSE stream as it passes through and returns the final `usage` object.
function meter(body, onUsage) {
  let buf = "", usage = null;
  const dec = new TextDecoder();
  return body.pipeThrough(new TransformStream({
    transform(chunk, ctl) {
      ctl.enqueue(chunk);
      buf += dec.decode(chunk, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const l of lines) {
        if (!l.startsWith("data:") || l.includes("[DONE]")) continue;
        try { const j = JSON.parse(l.slice(5)); if (j.usage) usage = j.usage; } catch {}
      }
    },
    flush() { onUsage(usage); },
  }));
}

async function chat(request, env, ctx) {
  const addr = await auth(request, env);
  if (!addr) return oaiError("Missing or invalid API key. Create one at https://velumagents.com/router", 401, "authentication_error");
  let b;
  try { b = await request.json(); } catch { return oaiError("Body must be JSON", 400); }
  if (!MODELS[b.model]) return oaiError(`Unknown model. Use one of: ${Object.keys(MODELS).join(", ")}`, 400);
  if (!Array.isArray(b.messages) || !b.messages.length) return oaiError("messages is required", 400);
  const p = (await prices(env))[b.model];
  if (!p) return oaiError("Model prices are unavailable, try again", 503, "server_error");
  const maxTokens = Math.min(Number(b.max_tokens || b.max_completion_tokens || DEFAULT_TOKENS) || DEFAULT_TOKENS, MAX_TOKENS);
  const promptChars = JSON.stringify(b.messages).length;
  const worst = toUnits((promptChars / 3) * p.prompt + maxTokens * p.completion);
  const a = await account(env, addr);
  if (a.available < worst) return oaiError(`Not enough Compute or credit for this request (needs up to ${worst} USDC units, ${a.available} available). Stake $VELUM or top up at https://velumagents.com/router`, 402, "insufficient_quota", view(a));
  const body = {
    model: b.model, messages: b.messages, max_tokens: maxTokens, stream: !!b.stream, usage: { include: true },
    provider: { data_collection: "deny" },
  };
  for (const k of ["temperature", "top_p", "stop", "seed", "presence_penalty", "frequency_penalty", "response_format", "tools", "tool_choice"]) if (b[k] !== undefined) body[k] = b[k];
  const up = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "content-type": "application/json", "HTTP-Referer": "https://velumagents.com", "X-Title": "Velum Router" },
    body: JSON.stringify(body),
  });
  const cost = (u) => (u?.cost != null ? toUnits(Number(u.cost)) : toUnits((u?.prompt_tokens || 0) * p.prompt + (u?.completion_tokens || 0) * p.completion));
  if (!up.ok) return oaiError("Upstream model error, you were not charged", up.status === 429 ? 429 : 502, "server_error");
  if (body.stream) {
    const out = meter(up.body, (u) => ctx.waitUntil(charge(env, addr, u ? cost(u) : worst).catch((e) => console.error("router charge", e.message))));
    return new Response(out, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", ...CORS } });
  }
  const d = await up.json();
  const c = d.usage ? cost(d.usage) : worst;
  ctx.waitUntil(charge(env, addr, c).catch((e) => console.error("router charge", e.message)));
  if (d.usage) { d.usage.velum_cost = c.toString(); delete d.usage.cost; delete d.usage.cost_details; }
  return json(d);
}

export async function handleRouter(request, env, ctx, path) {
  useRpc(env);
  if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (path === "/api/router/topup" && request.method === "POST") return topup(request, env);
  if (path === "/api/router/v1/keys" && request.method === "POST") return newKey(request, env);
  if (path === "/api/router/v1/models" && request.method === "GET") {
    const p = await prices(env);
    return json({ object: "list", data: Object.entries(MODELS).map(([id, name]) => ({ id, object: "model", owned_by: id.split("/")[0], name, context_length: p[id]?.context ?? null, price_per_mtok_usdc: p[id] ? { prompt: +(p[id].prompt * 1.1e6).toFixed(4), completion: +(p[id].completion * 1.1e6).toFixed(4) } : null })) });
  }
  if (path === "/api/router/v1/me" && request.method === "GET") {
    const addr = await auth(request, env);
    if (!addr) return oaiError("Missing or invalid API key", 401, "authentication_error");
    return json(view(await account(env, addr)));
  }
  if (path === "/api/router/v1/chat/completions" && request.method === "POST") return chat(request, env, ctx);
  if (path === "/api/router" || path === "/api/router/v1") return json({ baseURL: new URL(request.url).origin + "/api/router/v1", models: Object.keys(MODELS), compute: { per100kStaked: PER_UNIT.toString(), maxDaily: MAX_DAILY.toString(), staking: STAKING }, topup: [1, 5, 20], markup: "10%" });
  return oaiError("Not found", 404);
}
