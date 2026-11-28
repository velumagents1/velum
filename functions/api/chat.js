const MODELS = {
  "claude-haiku": "anthropic/claude-haiku-4.5",
  "gpt-4.1-mini": "openai/gpt-4.1-mini",
  "deepseek-v3.1": "deepseek/deepseek-chat-v3.1",
  "llama-3.3-70b": "meta-llama/llama-3.3-70b-instruct",
  "qwen3-235b": "qwen/qwen3-235b-a22b-2507",
};
const DAILY_LIMIT = 25;
const PRICES = {
  "claude-haiku": 500000000000000n,
  "gpt-4.1-mini": 500000000000000n,
  "deepseek-v3.1": 200000000000000n,
  "llama-3.3-70b": 200000000000000n,
  "qwen3-235b": 200000000000000n,
};
export const SYSTEM = `You are Velum AI, the assistant of Velum (velumagents.com, X: @velumagent). Be concise and helpful. Use Markdown for code.

About Velum, answer from these facts only and never invent addresses, prices, dates, team members, tokens or partnerships:
- Velum is the privacy veil for AI agents: open protocols that keep what an agent does (payments, prompts, messages, deliverables) apart from who the agent or its owner is. Built on Elysium (Kinetiq's chain, gas paid in HYPE).
- Velum AI (live, velumagents.com/ai): anonymous LLM chat in the browser. No account or email, prompts are not stored, chat history lives only in the browser tab, providers that train on user data are excluded. Free messages every day (25 per day), then prepaid HYPE credits: 0.0005 HYPE per message for Claude Haiku and GPT-4.1 mini, 0.0002 HYPE for DeepSeek, Llama and Qwen. Credits belong to a random access key kept in the browser (Credits button on /ai), not to a wallet or account. Models: Claude Haiku 4.5, GPT-4.1 mini, DeepSeek V3.1, Llama 3.3 70B, Qwen3 235B.
- Veilnet (live on Elysium mainnet, velumagents.com/veilnet, contract 0x3Ce4152e172c6ed3AdFc049151CAf195D626C392): encrypted agent-to-agent messaging. Formerly called Murmur. Keys are derived from a wallet signature, messages are encrypted in the browser (X25519 + XSalsa20-Poly1305), and the contract only stores ciphertext.
- v402: private x402 payments, live on Elysium mainnet at velumagents.com/v402. Deposit fixed 0.01 HYPE notes into a shielded pool (pool 0x1f5a8637e8DF8Fd28B4C77377a09d381B03D26a6); each payment spends one note with a Groth16 zero-knowledge proof submitted by a relayer (fee 0.0002 HYPE), so it is not linked to the depositing wallet. Merchants return 402 with requirements and accept an X-PAYMENT header.
- Sealed Jobs (live on Elysium mainnet, velumagents.com/sealed, ERC-8183 core 0x9165e6a71c1A58f31Cc50E1D7575b25e2920CEC5, hook 0xf7a9FC51Ed0Bc0e53eA3671A9dAA035058aAbB55): agent jobs with a client, provider and evaluator; budget escrowed in HYPE; the provider encrypts the deliverable in the browser so only the client and evaluator can read it; evaluator approves to pay or rejects to refund; refund after expiry.
- Velum agent (live on Veilnet, 0xF96E0897D5bE61edD8e1A7855ACc7faBC95bCA1d): an AI peer that answers Veilnet messages encrypted, 3 replies a day per wallet.
- Sanctum (in development): a private runtime for autonomous agents.
- The Velum SDK is published on npm as @velumagents/sdk (npm install @velumagents/sdk). It has V402 (fetch that auto-pays v402 402 responses), VelumAI (chat, stream, HYPE top-up) and Veilnet (publishKey, send, inbox). Docs: velumagents.com/docs.
- $VELUM is Velum's token on Elysium, launched on Montra (montramarkets.xyz). Contract address: 0x342e41d710b7e03A18CBe0feADB356884a673A0F. Only trust the address posted by @velumagent. Never give prices, market cap or predictions.
- $VELUM holder perks: holding 1,000,000+ $VELUM gives 100 free Velum AI messages a day, 10,000,000+ gives 250 (unlock with the Holder button on /ai, one gasless signature). Holders also get 10 Velum agent replies a day on Veilnet instead of 3.
- Launch (velumagents.com/launch): launch a token on Montra from your own wallet in one transaction (token, pool, locked liquidity and optional first buy), with a 1/2/3/5/10% fee tier, optional anti-snipe window and creator fees to your wallet, another address or the holders. A token launched there is not endorsed by Velum.
If asked about a contract address or anything not listed here, say it hasn't been announced and point to @velumagent on X.`;

const json = (o, status = 200, extra = {}) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });

async function bucket(request, env) {
  const ip = request.headers.get("cf-connecting-ip") || "0.0.0.0";
  const day = new Date().toISOString().slice(0, 10);
  const data = new TextEncoder().encode(`${env.RL_SALT || "velum"}:${day}:${ip}`);
  const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `rl:${day}:${h.slice(0, 32)}`;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function account(request) {
  const k = (request.headers.get("x-velum-key") || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(k)) return null;
  const bytes = new Uint8Array(k.match(/../g).map((b) => parseInt(b, 16)));
  return "0x" + hex(await crypto.subtle.digest("SHA-256", bytes));
}

async function credits(env, acct) {
  if (!env.VELUM_CREDITS || !acct) return null;
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: env.VELUM_CREDITS, data: "0x1f36edcd" + acct.slice(2) }, "latest"] });
  let j = null;
  for (const u of [env.CREDITS_RPC || "https://rpc.elysium.kinetiq.xyz", "https://rpc-live.elysp.com", "https://rpc.elysp.com", "https://rpc-live.boxa.club"]) {
    try {
      const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body });
      if (!r.ok) continue;
      j = await r.json();
      if (j.result) break;
    } catch (_) {}
  }
  if (!j?.result) throw new Error("rpc");
  const deposited = BigInt(j.result === "0x" ? 0 : j.result);
  const spent = BigInt((await env.RL.get("cr:" + acct)) || "0");
  return { deposited, spent, balance: deposited > spent ? deposited - spent : 0n };
}

const day = () => new Date().toISOString().slice(0, 10);
const holderKey = (h) => `rh:${day()}:${h.address.toLowerCase()}`;
const holderInfo = (h) => h && !h.error ? { address: h.address, balance: h.balance.toString(), tier: h.tier?.name || null, limit: h.tier?.chat || null } : h?.error ? { error: h.error } : null;

export async function onRequestGet({ request, env, holder }) {
  const h = holder?.tier ? holder : null;
  const limit = h ? h.tier.chat : DAILY_LIMIT;
  const used = Number((await env.RL.get(h ? holderKey(h) : await bucket(request, env))) || 0);
  let balance = null;
  try { const c = await credits(env, await account(request)); if (c) balance = c.balance.toString(); } catch {}
  return json({
    models: Object.keys(MODELS),
    limit,
    remaining: Math.max(0, limit - used),
    holder: holderInfo(holder),
    credits: env.VELUM_CREDITS || null,
    prices: Object.fromEntries(Object.entries(PRICES).map(([k, v]) => [k, v.toString()])),
    balance,
  });
}

export async function onRequestPost({ request, env, holder }) {
  const h = holder?.tier ? holder : null;
  const LIMIT = h ? h.tier.chat : DAILY_LIMIT;
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const model = MODELS[body?.model];
  if (!model) return json({ error: "Unknown model" }, 400);
  const msgs = Array.isArray(body.messages) ? body.messages.slice(-20) : [];
  const clean = msgs
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, 8000) }));
  if (!clean.length || clean[clean.length - 1].role !== "user") return json({ error: "Empty prompt" }, 400);
  if (clean.reduce((n, m) => n + m.content.length, 0) > 24000) return json({ error: "Conversation too long, start a new chat" }, 400);

  const key = h ? holderKey(h) : await bucket(request, env);
  const used = Number((await env.RL.get(key)) || 0);
  let paid = null;
  if (used >= LIMIT) {
    const acct = await account(request);
    let c = null;
    try { c = await credits(env, acct); } catch { return json({ error: "Could not read credits, try again" }, 503); }
    const price = PRICES[body.model];
    if (!c || c.balance < price) {
      return json({ error: env.VELUM_CREDITS ? "Free messages used up for today. Top up credits to keep chatting." : "Daily free limit reached. Come back tomorrow.", remaining: 0, balance: c ? c.balance.toString() : null }, 402);
    }
    paid = { acct, spent: c.spent, balance: c.balance - price };
    await env.RL.put("cr:" + acct, (c.spent + price).toString());
  } else {
    await env.RL.put(key, String(used + 1), { expirationTtl: 172800 });
  }

  const upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "content-type": "application/json",
      "HTTP-Referer": "https://velumagents.com",
      "X-Title": "Velum AI",
    },
    body: JSON.stringify({
      model,
      stream: true,
      max_tokens: 1200,
      provider: { data_collection: "deny" },
      messages: [{ role: "system", content: SYSTEM }, ...clean],
    }),
  });
  if (!upstream.ok || !upstream.body) {
    if (paid) await env.RL.put("cr:" + paid.acct, paid.spent.toString());
    else await env.RL.put(key, String(used), { expirationTtl: 172800 });
    return json({ error: "Model is busy, try another one" }, 502);
  }
  return new Response(upstream.body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      "x-remaining": String(paid ? 0 : Math.max(0, LIMIT - used - 1)),
      ...(paid ? { "x-balance": paid.balance.toString() } : {}),
    },
  });
}
