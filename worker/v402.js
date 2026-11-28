import { SYSTEM } from "../functions/api/chat.js";
// v402: private x402 payments on Elysium.
//   GET  /api/v402         config for clients
//   POST /api/v402/relay   submit a spend proof; the relayer pays gas and takes a fee
//   POST /api/v402/ask     x402-style paid endpoint: 402 + requirements, then X-PAYMENT
import { Wallet, Transaction } from "ethers";

const CHAIN_ID = 99901;
let READ_RPC = "https://rpc.elysium.kinetiq.xyz";
let SEND_RPC = "https://rpc.elysium.kinetiq.xyz";
const WITHDRAWAL_TOPIC = "0xd1dec43cb733ef30734a816d655b84537e755d9fab510f7dd9eb6a6bd0b6eb73";
const FIELD = 21888242871839275222246405745257894186394575701042327255885658330852209125617n;
const MEMO_TTL = 900;
const WITHDRAW_SEL = "0x279b63ae";
const MODEL = "meta-llama/llama-3.3-70b-instruct";

const json = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store", ...h } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isAddr = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
const word = (v) => BigInt(v).toString(16).padStart(64, "0");

function cfg(env) {
  if (!env.V402_POOL || !env.V402_RELAYER || !env.V402_PAYTO) return null;
  return {
    chainId: CHAIN_ID,
    pool: env.V402_POOL,
    denomination: env.V402_DENOM || "10000000000000000",
    relayer: env.V402_RELAYER,
    relayerFee: env.V402_FEE || "200000000000000",
    payTo: env.V402_PAYTO,
    wasm: "/zk/v402-withdraw.wasm",
    zkey: "/zk/v402-withdraw.zkey",
  };
}

const FALLBACK_RPCS = ["https://rpc.elysp.com", "https://rpc-live.boxa.club"];
const transient = (e) => /rate limit|too many|limit exceeded|upstream|unavailable|timeout|gateway/i.test(String(e?.message || "")) || e?.code === -32017 || e?.code === -32005;

// Elysium RPCs rate-limit Cloudflare egress IPs hard, so retry across endpoints with backoff.
export async function rpc(url, method, params, rounds = 8) {
  let last = { error: { message: "All RPCs failed" } };
  const urls = [url, ...FALLBACK_RPCS.filter((x) => x !== url)];
  for (let round = 0; round < rounds; round++) {
    if (round) await sleep(200 * round + Math.random() * 200);
    for (const u of urls) {
      try {
        const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(4000) });
        const j = await r.json().catch(() => null);
        if (!j || (!r.ok && !j.error)) { last = { error: { message: `HTTP ${r.status}` } }; continue; }
        if (j.error && (transient(j.error) || !r.ok)) { last = j; continue; }
        return j;
      } catch (e) { last = { error: { message: String(e.message || e) } }; }
    }
  }
  last.busy = true;
  return last;
}

function encodeWithdraw(p) {
  const nums = [...p.a, p.b[0][0], p.b[0][1], p.b[1][0], p.b[1][1], ...p.c, p.root, p.nullifierHash, p.recipient, p.relayer, p.fee, p.memo];
  return WITHDRAW_SEL + nums.map(word).join("");
}

function validProof(p) {
  try {
    const n = [...p.a, ...p.b.flat(), ...p.c, p.root, p.nullifierHash, p.fee, p.memo].map(BigInt);
    return p.b.length === 2 && p.b.every((x) => x.length === 2) && p.a.length === 2 && p.c.length === 2 && n.every((x) => x >= 0n) && isAddr(p.recipient) && isAddr(p.relayer);
  } catch { return false; }
}

async function relay(request, env, c) {
  if (!env.RELAYER_KEY) return json({ error: "Relayer offline" }, 503);
  let p;
  try { p = await request.json(); } catch { return json({ error: "Bad JSON" }, 400); }
  if (!validProof(p)) return json({ error: "Malformed proof" }, 400);
  if (p.relayer.toLowerCase() !== c.relayer.toLowerCase()) return json({ error: "Proof is bound to a different relayer" }, 400);
  if (BigInt(p.fee) < BigInt(c.relayerFee)) return json({ error: `Relayer fee must be at least ${c.relayerFee} wei` }, 400);
  const data = encodeWithdraw(p);
  const sim = await rpc(READ_RPC, "eth_call", [{ from: c.relayer, to: c.pool, data }, "latest"]);
  if (sim.busy) return json({ error: "Elysium RPC is busy, try again in a few seconds" }, 503);
  if (sim.error) return json({ error: "Proof rejected by pool", detail: sim.error.data || sim.error.message }, 400);

  const wallet = new Wallet(env.RELAYER_KEY);
  const hint = p.hint || {};
  const nr = await rpc(SEND_RPC, "eth_getTransactionCount", [wallet.address, "pending"]);
  const nonce = nr.result ? Number(BigInt(nr.result)) : Number.isSafeInteger(Number(hint.nonce)) && Number(hint.nonce) >= 0 ? Number(hint.nonce) : null;
  if (nonce === null) return json({ error: "Elysium RPC is busy, try again in a few seconds" }, 503);
  const gp = await rpc(READ_RPC, "eth_gasPrice", [], 3);
  const MAX_GP = 5000000000n;
  let gasPrice = gp.result ? BigInt(gp.result) : /^\d{1,12}$/.test(String(hint.gasPrice || "")) ? BigInt(hint.gasPrice) : 1000000000n;
  gasPrice = (gasPrice * 12n) / 10n; if (gasPrice > MAX_GP) gasPrice = MAX_GP;
  const raw = await wallet.signTransaction(Transaction.from({ type: 0, chainId: CHAIN_ID, nonce, gasPrice, gasLimit: 450000n, to: c.pool, data, value: 0n }));
  const hash = Transaction.from(raw).hash;
  // The client also broadcasts `raw` from its own RPC, so a busy RPC here does not block the payment.
  const sent = await rpc(SEND_RPC, "eth_sendRawTransaction", [raw], 4);
  const m = String(sent.error?.message || "");
  if (sent.error) console.log("v402 send error", m);
  return json({ tx: hash, raw, status: "pending", ...(sent.error && !/already known/i.test(m) ? { sendError: m } : {}) }, 202);
}

function randomMemo() {
  const b = crypto.getRandomValues(new Uint8Array(31));
  return "0x" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function requirements(c, memo, origin) {
  return {
    x402Version: 1,
    error: "Payment required",
    accepts: [{
      scheme: "v402", network: "elysium", chainId: c.chainId, asset: "HYPE",
      maxAmountRequired: c.denomination, payTo: c.payTo, pool: c.pool, memo,
      relayer: c.relayer, relayerFee: c.relayerFee, relay: origin + "/api/v402/relay",
      resource: origin + "/api/v402/ask", maxTimeoutSeconds: MEMO_TTL,
      description: "One Velum AI answer, paid privately from the v402 pool.",
    }],
  };
}

async function verifyPayment(env, c, pay) {
  if (!pay || !/^0x[0-9a-fA-F]{64}$/.test(pay.tx || "") || !/^0x[0-9a-fA-F]{1,64}$/.test(pay.memo || "")) return "Malformed X-PAYMENT";
  const memo = BigInt(pay.memo);
  if (memo >= FIELD) return "Bad memo";
  const key = "v4m:" + memo.toString(16);
  const st = await env.RL.get(key);
  if (!st) return "Unknown or expired payment request";
  if (st !== "open" && st !== "paid:" + pay.tx.toLowerCase()) return "Payment request already used";
  const r = await rpc(READ_RPC, "eth_getTransactionReceipt", [pay.tx]);
  if (r.busy) return { busy: true };
  if (!r.result) return "Payment not found onchain yet";
  if (r.result.status !== "0x1") return "Payment transaction failed";
  const ok = (r.result.logs || []).some((l) =>
    l.address.toLowerCase() === c.pool.toLowerCase() && l.topics[0] === WITHDRAWAL_TOPIC &&
    BigInt(l.topics[1]) === BigInt(c.payTo) && BigInt("0x" + l.data.slice(2 + 64, 2 + 128)) === memo);
  if (!ok) return "Transaction does not pay this request";
  await env.RL.put(key, "paid:" + pay.tx.toLowerCase(), { expirationTtl: MEMO_TTL });
  return { key };
}

async function ask(request, env, c) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Bad JSON" }, 400); }
  const prompt = String(body.prompt || "").trim().slice(0, 4000);
  if (!prompt) return json({ error: "Empty prompt" }, 400);
  const origin = new URL(request.url).origin;
  const header = request.headers.get("x-payment");
  if (!header) {
    const memo = randomMemo();
    await env.RL.put("v4m:" + BigInt(memo).toString(16), "open", { expirationTtl: MEMO_TTL });
    return json(requirements(c, memo, origin), 402);
  }
  let pay;
  try { pay = JSON.parse(atob(header)); } catch { return json({ error: "Malformed X-PAYMENT" }, 400); }
  const v = await verifyPayment(env, c, pay);
  if (typeof v === "string") return json({ error: v }, 402);
  if (v.busy) return json({ error: "Elysium RPC is busy, retry with the same X-PAYMENT" }, 503);
  const up = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "content-type": "application/json", "HTTP-Referer": "https://velumagents.com", "X-Title": "Velum v402" },
    body: JSON.stringify({ model: MODEL, max_tokens: 800, provider: { data_collection: "deny" }, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }] }),
  });
  const d = await up.json().catch(() => null);
  const answer = d?.choices?.[0]?.message?.content;
  if (!up.ok || !answer) return json({ error: "Model is busy, retry with the same X-PAYMENT" }, 502);
  await env.RL.put(v.key, "used", { expirationTtl: MEMO_TTL });
  const receipt = btoa(JSON.stringify({ success: true, scheme: "v402", tx: pay.tx }));
  return json({ answer, paid: { tx: pay.tx, amount: c.denomination } }, 200, { "x-payment-response": receipt });
}

export async function handleV402(request, env, path) {
  if (env.V402_READ_RPC) READ_RPC = env.V402_READ_RPC;
  if (env.V402_SEND_RPC) SEND_RPC = env.V402_SEND_RPC;
  const c = cfg(env);
  if (!c) return json({ error: "v402 is not live yet" }, 503);
  if (path === "/api/v402" && request.method === "GET") return json(c);
  if (path === "/api/v402/relay" && request.method === "POST") return relay(request, env, c);
  if (path === "/api/v402/ask" && request.method === "POST") return ask(request, env, c);
  return json({ error: "Not found" }, 404);
}
