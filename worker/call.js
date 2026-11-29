// Velum Call: x402 "exact" payments in USDC on Elysium, plus a directory of paid APIs.
// Elysium USDC has EIP-2612 permit but no EIP-3009, so payers sign a TransferWithAuthorization for
// the VelumPay contract instead of the token; the first payment carries a permit for the allowance.
//   GET  /api/call                 facilitator config (domain, types, contracts)
//   POST /api/call/verify          { paymentPayload, paymentRequirements } -> { isValid, payer }
//   POST /api/call/settle          same body -> { success, transaction, network, payer }
//   GET  /api/call/services        directory
//   POST /api/call/services        list an endpoint (wallet signature, endpoint must answer 402)
//   POST /api/call/services/remove delist (wallet signature)
//   POST /api/call/ai              paid: one Velum AI answer, 0.01 USDC
//   GET  /api/call/chain           paid: Elysium snapshot, 0.001 USDC
import { Wallet, Transaction, Interface, Signature, verifyTypedData, verifyMessage, getAddress, id } from "ethers";
import { rpc } from "./v402.js";
import { SYSTEM } from "../functions/api/chat.js";

const CHAIN_ID = 99901;
const NETWORK = "elysium";
const USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65";
const PAY = "0xEF87454af5e92370d9B0aa7a36b520e092E71B49";
const TASKS = "0x48Fe7d9d5B6bdE64cE0517AEA440322cCDA5Cc6C";
const STAKING = "0xD918fdabb29aB58dbC533769B622b5f856d8C21e";
let RPC = "https://rpc.elysium.kinetiq.xyz";
const MODEL = "meta-llama/llama-3.3-70b-instruct";
const MIN_PRICE = 1000n;
const MAX_PRICE = 100_000_000n;
const MAX_TIMEOUT = 600;
const PROBE_EVERY = 3600;
const MAX_SERVICES = 200, MAX_PER_OWNER = 10;

export const DOMAIN = { name: "VelumPay", version: "1", chainId: CHAIN_ID, verifyingContract: PAY };
export const TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
  ],
};
const PAY_I = new Interface([
  "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s)",
  "function permitAndTransfer((uint256 value,uint256 deadline,uint8 v,bytes32 r,bytes32 s) p,(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s) a)",
]);
const READ_I = new Interface(["function blockNumber() view returns (uint256)", "function taskCount() view returns (uint256)", "function totalStaked() view returns (uint256)"]);

const json = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*", "access-control-expose-headers": "x-payment-response", ...h } });
const isAddr = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
const same = (a, b) => isAddr(a) && isAddr(b) && a.toLowerCase() === b.toLowerCase();
const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (o) => btoa(JSON.stringify(o));

export function requirements({ price, payTo, resource, description, mimeType = "application/json", origin }) {
  return {
    scheme: "exact", network: NETWORK, maxAmountRequired: String(price), resource, description, mimeType,
    payTo, maxTimeoutSeconds: 300, asset: USDC,
    extra: { name: DOMAIN.name, version: DOMAIN.version, chainId: CHAIN_ID, verifyingContract: PAY, facilitator: origin + "/api/call", permitDomain: { name: "USDC", version: "1" } },
  };
}

// A lagging RPC can miss the contract, and an eth_call to an empty address "succeeds".
let payCode = false;
async function payLive() {
  if (payCode) return true;
  const c = await rpc(RPC, "eth_getCode", [PAY, "latest"], 3);
  payCode = !!(c.result && c.result.length > 2);
  return payCode;
}
const PAID_TOPIC = id("Paid(address,address,uint256,bytes32)");
const paidLog = (rc, a) => (rc.logs || []).some((l) => same(l.address, PAY) && l.topics[0] === PAID_TOPIC && l.topics[3]?.toLowerCase() === a.nonce.toLowerCase() && BigInt(l.topics[1]) === BigInt(a.from));

function calldata(p) {
  const a = p.payload.authorization, sig = Signature.from(p.payload.signature);
  const auth = [a.from, a.to, BigInt(a.value), BigInt(a.validAfter), BigInt(a.validBefore), a.nonce, sig.v, sig.r, sig.s];
  if (!p.payload.permit) return PAY_I.encodeFunctionData("transferWithAuthorization", auth);
  const ps = Signature.from(p.payload.permit.signature);
  return PAY_I.encodeFunctionData("permitAndTransfer", [[BigInt(p.payload.permit.value), BigInt(p.payload.permit.deadline), ps.v, ps.r, ps.s], auth]);
}

export async function verify(env, p, req) {
  const bad = (invalidReason, payer) => ({ isValid: false, invalidReason, payer });
  try {
    if (!p || p.scheme !== "exact" || p.network !== NETWORK) return bad("unsupported_scheme");
    if (!req || req.scheme !== "exact" || req.network !== NETWORK || !same(req.asset, USDC)) return bad("unsupported_requirements");
    const a = p.payload?.authorization;
    if (!a || !isAddr(a.from) || !isAddr(a.to) || !/^0x[0-9a-fA-F]{64}$/.test(a.nonce || "")) return bad("invalid_payload");
    if (!same(a.to, req.payTo)) return bad("invalid_exact_evm_payload_recipient_mismatch", a.from);
    if (BigInt(a.value) < BigInt(req.maxAmountRequired)) return bad("invalid_exact_evm_payload_authorization_value", a.from);
    if (BigInt(a.value) < MIN_PRICE) return bad("value_below_minimum", a.from);
    if (Number(a.validAfter) > now()) return bad("invalid_exact_evm_payload_authorization_valid_after", a.from);
    if (Number(a.validBefore) < now() + 6 || Number(a.validBefore) > now() + MAX_TIMEOUT + 60) return bad("invalid_exact_evm_payload_authorization_valid_before", a.from);
    const msg = { from: a.from, to: a.to, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore), nonce: a.nonce };
    if (!same(verifyTypedData(DOMAIN, TYPES, msg, p.payload.signature), a.from)) return bad("invalid_exact_evm_payload_signature", a.from);
    if (!(await payLive())) return { busy: true, ...bad("rpc_busy", a.from) };
    const from = env.RELAYER_KEY ? new Wallet(env.RELAYER_KEY).address : a.to;
    const sim = await rpc(RPC, "eth_call", [{ from, to: PAY, data: calldata(p) }, "latest"], 4);
    if (sim.busy) return { busy: true, ...bad("rpc_busy", a.from) };
    if (sim.error) return bad("simulation_failed: " + (sim.error.data || sim.error.message || ""), a.from);
    return { isValid: true, payer: getAddress(a.from) };
  } catch (e) {
    return bad("invalid_payload: " + String(e.message || e).slice(0, 120));
  }
}

export async function settle(env, p, req) {
  const v = await verify(env, p, req);
  if (!v.isValid) return { success: false, errorReason: v.invalidReason, network: NETWORK, payer: v.payer, busy: v.busy };
  if (!env.RELAYER_KEY) return { success: false, errorReason: "facilitator_offline", network: NETWORK, payer: v.payer };
  const w = new Wallet(env.RELAYER_KEY), data = calldata(p);
  const est = await rpc(RPC, "eth_estimateGas", [{ from: w.address, to: PAY, data }], 3);
  const gasLimit = est.result ? (BigInt(est.result) * 13n) / 10n : 250000n;
  const gp = await rpc(RPC, "eth_gasPrice", [], 3);
  let gasPrice = gp.result ? (BigInt(gp.result) * 12n) / 10n : 1000000000n;
  if (gasPrice > 5000000000n) gasPrice = 5000000000n;
  let hash = null;
  for (let i = 0; i < 3 && !hash; i++) {
    const nr = await rpc(RPC, "eth_getTransactionCount", [w.address, "pending"], 3);
    if (!nr.result) continue;
    const raw = await w.signTransaction(Transaction.from({ type: 0, chainId: CHAIN_ID, nonce: Number(BigInt(nr.result)) + i, gasPrice, gasLimit, to: PAY, data, value: 0n }));
    const sent = await rpc(RPC, "eth_sendRawTransaction", [raw], 3);
    if (!sent.error || /already known/i.test(sent.error.message || "")) hash = Transaction.from(raw).hash;
    else if (!/nonce|underpriced/i.test(sent.error.message || "")) return { success: false, errorReason: "send_failed: " + sent.error.message, network: NETWORK, payer: v.payer };
  }
  if (!hash) return { success: false, errorReason: "rpc_busy", network: NETWORK, payer: v.payer, busy: true };
  for (let i = 0; i < 20; i++) {
    await sleep(1200);
    const r = await rpc(RPC, "eth_getTransactionReceipt", [hash], 2);
    if (r.result) return r.result.status === "0x1" && paidLog(r.result, p.payload.authorization)
      ? { success: true, transaction: hash, network: NETWORK, payer: v.payer }
      : { success: false, errorReason: "transaction_reverted", transaction: hash, network: NETWORK, payer: v.payer };
  }
  return { success: false, errorReason: "settlement_pending", transaction: hash, network: NETWORK, payer: v.payer, busy: true };
}

export function decodeHeader(h) {
  try { return JSON.parse(atob(h)); } catch { return null; }
}

// Wraps a paid resource: 402 without X-PAYMENT, otherwise verify -> run -> settle -> respond.
async function paid(request, env, opts, run) {
  const origin = new URL(request.url).origin;
  const req = requirements({ ...opts, origin, resource: origin + new URL(request.url).pathname });
  const header = request.headers.get("x-payment");
  if (!header) return json({ x402Version: 1, error: "X-PAYMENT header is required", accepts: [req] }, 402);
  const p = decodeHeader(header);
  const v = await verify(env, p, req);
  if (!v.isValid) return json({ x402Version: 1, error: v.invalidReason, accepts: [req] }, v.busy ? 503 : 402);
  const out = await run();
  if (out.error) return json(out, out.status || 502);
  const s = await settle(env, p, req);
  if (!s.success) return json({ x402Version: 1, error: s.errorReason, transaction: s.transaction, accepts: [req] }, s.busy ? 503 : 402);
  return json(out, 200, { "x-payment-response": b64(s) });
}

async function aiAnswer(request, env) {
  let body;
  try { body = await request.clone().json(); } catch { body = {}; }
  const prompt = String(body.prompt || "").trim().slice(0, 4000);
  return { prompt, run: async () => {
    if (!prompt) return { error: "Send JSON { \"prompt\": \"...\" }", status: 400 };
    const up = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "content-type": "application/json", "HTTP-Referer": "https://velumagents.com", "X-Title": "Velum Call" },
      body: JSON.stringify({ model: MODEL, max_tokens: 800, provider: { data_collection: "deny" }, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }] }),
    });
    const d = await up.json().catch(() => null);
    const answer = d?.choices?.[0]?.message?.content;
    return up.ok && answer ? { answer, model: "llama-3.3-70b" } : { error: "Model is busy, retry with a new payment" };
  } };
}

const num = (x) => (x?.result && x.result !== "0x" ? BigInt(x.result) : null);

async function chainSnapshot() {
  const call = (to, fn) => rpc(RPC, "eth_call", [{ to, data: READ_I.encodeFunctionData(fn) }, "latest"], 3);
  const [b, g, t, s] = await Promise.all([rpc(RPC, "eth_getBlockByNumber", ["latest", false], 3), rpc(RPC, "eth_gasPrice", [], 3), call(TASKS, "taskCount"), call(STAKING, "totalStaked")]);
  if (!b.result) return { error: "Elysium RPC is busy", status: 503 };
  return {
    chainId: CHAIN_ID, block: Number(BigInt(b.result.number)), timestamp: Number(BigInt(b.result.timestamp)),
    gasPriceWei: g.result ? BigInt(g.result).toString() : null,
    velumTasks: num(t) === null ? null : Number(num(t)),
    velumStaked: num(s) === null ? null : num(s).toString(),
  };
}

// ---------- directory ----------
const builtins = (origin, env) => [
  { id: "velum-ai", name: "Velum AI answer", url: origin + "/api/call/ai", method: "POST", body: '{"prompt":"gm"}', description: "One Llama 3.3 70B answer from Velum AI. Prompts are not stored.", owner: "velum", builtin: true, price: "10000", payTo: env.V402_PAYTO },
  { id: "elysium-snapshot", name: "Elysium snapshot", url: origin + "/api/call/chain", method: "GET", description: "Latest Elysium block, gas price, Velum task count and total $VELUM staked.", owner: "velum", builtin: true, price: "1000", payTo: env.V402_PAYTO },
];

export const listingMessage = (s, issued) => `Velum Call listing\n\nName: ${s.name}\nURL: ${s.url}\nMethod: ${s.method}\nDescription: ${s.description}\nIssued: ${issued}`;
export const removeMessage = (url, issued) => `Velum Call remove\n\nURL: ${url}\nIssued: ${issued}`;

async function list(env) { return (await env.RL.get("cs:list", "json")) || []; }

async function probe(s) {
  try {
    const r = await fetch(s.url, { method: s.method, headers: { "content-type": "application/json", "user-agent": "VelumCall/1 (+https://velumagents.com/call)" }, body: s.method === "POST" ? (s.body || "{}") : undefined, redirect: "manual", signal: AbortSignal.timeout(8000) });
    if (r.status !== 402) return { status: "invalid", reason: `expected 402, got ${r.status}` };
    const d = await r.json().catch(() => null);
    const a = (d?.accepts || []).find((x) => x.scheme === "exact" && x.network === NETWORK && same(x.asset, USDC) && same(x.extra?.verifyingContract, PAY));
    if (!a) return { status: "invalid", reason: "no exact/elysium USDC requirement for VelumPay" };
    if (!isAddr(a.payTo)) return { status: "invalid", reason: "bad payTo" };
    const price = BigInt(a.maxAmountRequired || 0);
    if (price < MIN_PRICE || price > MAX_PRICE) return { status: "invalid", reason: "price out of range (0.001 to 100 USDC)" };
    return { status: "live", price: price.toString(), payTo: getAddress(a.payTo) };
  } catch (e) {
    return { status: "offline", reason: String(e.message || e).slice(0, 80) };
  }
}

function cleanListing(b) {
  const s = { name: String(b.name || "").trim().slice(0, 60), url: String(b.url || "").trim(), method: b.method === "GET" ? "GET" : "POST", description: String(b.description || "").trim().slice(0, 240) };
  let u;
  try { u = new URL(s.url); } catch { return null; }
  if (u.protocol !== "https:" || s.url.length > 300 || !s.name) return null;
  return s;
}

function freshIssued(issued) {
  const t = Date.parse(issued);
  return Number.isFinite(t) && Math.abs(Date.now() - t) < 15 * 60 * 1000;
}

async function addService(request, env) {
  let b;
  try { b = await request.json(); } catch { return json({ error: "Bad JSON" }, 400); }
  const s = cleanListing(b);
  if (!s) return json({ error: "Name and an https URL are required" }, 400);
  if (!freshIssued(b.issued)) return json({ error: "Signature expired, sign again" }, 400);
  let owner;
  try { owner = getAddress(verifyMessage(listingMessage(s, b.issued), b.signature)); } catch { return json({ error: "Bad signature" }, 400); }
  const all = await list(env);
  const prev = all.find((x) => x.url === s.url);
  if (prev && !same(prev.owner, owner)) return json({ error: "This URL is listed by another wallet" }, 409);
  if (!prev && all.filter((x) => same(x.owner, owner)).length >= MAX_PER_OWNER) return json({ error: `Max ${MAX_PER_OWNER} listings per wallet` }, 400);
  if (!prev && all.length >= MAX_SERVICES) return json({ error: "Directory is full" }, 503);
  const pr = await probe(s);
  if (pr.status !== "live") return json({ error: "Endpoint check failed: " + pr.reason }, 400);
  const id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s.url)))].slice(0, 6).map((x) => x.toString(16).padStart(2, "0")).join("");
  const item = { id, ...s, owner, price: pr.price, payTo: pr.payTo, status: "live", checkedAt: now(), createdAt: prev?.createdAt || now() };
  await env.RL.put("cs:list", JSON.stringify([...all.filter((x) => x.url !== s.url), item]));
  return json({ service: item }, prev ? 200 : 201);
}

async function removeService(request, env) {
  let b;
  try { b = await request.json(); } catch { return json({ error: "Bad JSON" }, 400); }
  if (!freshIssued(b.issued)) return json({ error: "Signature expired, sign again" }, 400);
  let who;
  try { who = verifyMessage(removeMessage(String(b.url), b.issued), b.signature); } catch { return json({ error: "Bad signature" }, 400); }
  const all = await list(env);
  const it = all.find((x) => x.url === b.url);
  if (!it) return json({ error: "Not listed" }, 404);
  if (!same(it.owner, who)) return json({ error: "Only the wallet that listed it can remove it" }, 403);
  await env.RL.put("cs:list", JSON.stringify(all.filter((x) => x.url !== b.url)));
  return json({ removed: b.url });
}

export async function probeAll(env) {
  if (!env.RL) return { skipped: true };
  const last = Number((await env.RL.get("cs:probed")) || 0);
  if (now() - last < PROBE_EVERY) return { skipped: "recent" };
  await env.RL.put("cs:probed", String(now()));
  const all = await list(env);
  if (!all.length) return { probed: 0 };
  const out = [];
  for (const s of all) {
    const pr = await probe(s);
    const misses = pr.status === "live" ? 0 : (s.misses || 0) + 1;
    if (misses >= 72) continue;
    out.push({ ...s, status: pr.status, reason: pr.reason, price: pr.price || s.price, payTo: pr.payTo || s.payTo, checkedAt: now(), misses });
  }
  await env.RL.put("cs:list", JSON.stringify(out));
  return { probed: all.length, kept: out.length };
}

export function useRpc(env) { if (env.CALL_RPC) RPC = env.CALL_RPC; }

export async function handleCall(request, env, path) {
  useRpc(env);
  const origin = new URL(request.url).origin;
  if (request.method === "OPTIONS") return new Response(null, { headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,x-payment", "access-control-allow-methods": "GET,POST", "access-control-expose-headers": "x-payment-response" } });
  if (path === "/api/call" && request.method === "GET") {
    const relayer = env.RELAYER_KEY ? new Wallet(env.RELAYER_KEY).address : null;
    return json({ x402Version: 1, scheme: "exact", network: NETWORK, chainId: CHAIN_ID, asset: USDC, velumPay: PAY, domain: DOMAIN, types: TYPES, permitDomain: { name: "USDC", version: "1", chainId: CHAIN_ID, verifyingContract: USDC }, relayer, verify: origin + "/api/call/verify", settle: origin + "/api/call/settle", services: origin + "/api/call/services" });
  }
  if ((path === "/api/call/verify" || path === "/api/call/settle") && request.method === "POST") {
    let b;
    try { b = await request.json(); } catch { return json({ error: "Bad JSON" }, 400); }
    const p = typeof b.paymentHeader === "string" ? decodeHeader(b.paymentHeader) : b.paymentPayload;
    const r = path.endsWith("verify") ? await verify(env, p, b.paymentRequirements) : await settle(env, p, b.paymentRequirements);
    delete r.busy;
    return json(r);
  }
  if (path === "/api/call/services" && request.method === "GET") {
    const all = await list(env);
    return json({ services: [...builtins(origin, env).map((s) => ({ ...s, status: "live" })), ...all] });
  }
  if (path === "/api/call/services" && request.method === "POST") return addService(request, env);
  if (path === "/api/call/services/remove" && request.method === "POST") return removeService(request, env);
  if (path === "/api/call/ai" && request.method === "POST") {
    const a = await aiAnswer(request, env);
    return paid(request, env, { price: 10000n, payTo: env.V402_PAYTO, description: "One Velum AI answer (Llama 3.3 70B)" }, a.run);
  }
  if (path === "/api/call/chain" && request.method === "GET") return paid(request, env, { price: 1000n, payTo: env.V402_PAYTO, description: "Elysium snapshot: block, gas, Velum tasks and stake" }, chainSnapshot);
  return json({ error: "Not found" }, 404);
}
