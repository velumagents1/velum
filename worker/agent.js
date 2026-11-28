// Velum agent: an always-on Veilnet peer. Every minute it reads new encrypted messages
// sent to it, answers with Velum AI and sends the reply back encrypted, so anyone can try Veilnet alone.
import nacl from "tweetnacl";
import { Wallet, Interface, getBytes, hexlify, keccak256, concat } from "ethers";
import { SYSTEM } from "../functions/api/chat.js";
import { velumBalance, tierFor } from "./holder.js";
const RPC = "https://rpc.elysium.kinetiq.xyz";
// Reads go through Montra's public RPC first: the official one often refuses Cloudflare egress.
const READS = ["https://rpc.montramarkets.xyz", RPC, "https://rpc.elysp.com"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpcOn(urls, method, params, rounds = 4) {
  let last = { error: { message: "All RPCs failed" } };
  for (let round = 0; round < rounds; round++) {
    if (round) await sleep(400 * round);
    for (const u of urls) {
      try {
        const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(6000) });
        const j = await r.json().catch(() => null);
        if (j && "result" in j) return j;
        last = j?.error ? j : { error: { message: `HTTP ${r.status}` } };
        if (j?.error && method !== "eth_sendRawTransaction" && !/rate|limit|unavailable|busy|timeout|gateway/i.test(j.error.message || "")) return j;
      } catch (e) { last = { error: { message: String(e.message || e) } }; }
    }
  }
  return last;
}
const rpc = (url, method, params) => rpcOn(method === "eth_sendRawTransaction" ? [RPC] : READS, method, params);
async function broadcast(raw) {
  const s = await rpcOn([RPC], "eth_sendRawTransaction", [raw], 6);
  if (s.error && !/known|already|nonce too low/i.test(s.error.message || "")) return false;
  return true;
}
const CHAIN_ID = 99901;
const KEY_MSG = "Velum Veilnet encryption key v1\n\nSigning derives your private messaging key. It costs no gas and never leaves this browser.";
const MODEL = "meta-llama/llama-3.3-70b-instruct";
const PER_SENDER_DAY = 3;
const PER_DAY = 30;
const HOLDER_PER_DAY = 40;
const BATCH = 4;
const MAX_REPLY = 600;
const VN = new Interface([
  "function keyOf(address) view returns (bytes32)",
  "function send(address to, bytes ciphertext) returns (uint256)",
  "function threadCount(address) view returns (uint256)",
  "function thread(address who,uint256 start,uint256 limit) view returns (uint256[] ids, tuple(address from,address to,uint64 timestamp,bytes ciphertext)[] out)",
]);
const PROMPT = SYSTEM + `

You are now replying as the Velum agent inside Veilnet, Velum's end-to-end encrypted agent messaging. The user's message reached you encrypted on Elysium and your reply goes back the same way: only they can read it. Reply in plain text, no Markdown, in the user's language, at most 3 short sentences.`;

async function call(to, fn, args) {
  const j = await rpc(RPC, "eth_call", [{ to, data: VN.encodeFunctionData(fn, args) }, "latest"]);
  if (j.error) throw new Error(j.error.message);
  return VN.decodeFunctionResult(fn, j.result);
}

async function answer(env, text) {
  const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "x-title": "Velum agent" },
    body: JSON.stringify({ model: MODEL, max_tokens: 220, messages: [{ role: "system", content: PROMPT }, { role: "user", content: text.slice(0, 2000) }] }),
  });
  const j = await r.json().catch(() => null);
  const out = j?.choices?.[0]?.message?.content?.trim();
  if (!out) throw new Error("LLM failed: " + r.status);
  return out.length > MAX_REPLY ? out.slice(0, MAX_REPLY - 1) + "…" : out;
}

export async function agentPending(env) {
  return env.RL ? await env.RL.get("ag:pend", "json") : null;
}

export async function runAgent(env, now = Date.now()) {
  if (!env.AGENT_KEY || !env.VEILNET || !env.RL) return { skipped: "not configured" };
  const kv = env.RL;
  const w = new Wallet(env.AGENT_KEY);
  const me = w.address;
  const [pend0, i0, cnt] = await Promise.all([kv.get("ag:pend"), kv.get("ag:i"), call(env.VEILNET, "threadCount", [me]).catch(() => null)]);
  if (!pend0 && cnt && Number(cnt[0]) <= Number(i0 || 0)) return { idle: true };
  if (await kv.get("ag:lock")) return { skipped: "locked" };
  await kv.put("ag:lock", "1", { expirationTtl: 60 });
  const done = [];
  try {
    const kp = nacl.box.keyPair.fromSecretKey(getBytes(keccak256(w.signMessageSync(KEY_MSG))));
    const [mine] = await call(env.VEILNET, "keyOf", [me]);
    if (mine !== hexlify(kp.publicKey)) return { skipped: "key not published" };
    const pend = await kv.get("ag:pend", "json");
    if (pend) {
      const c = await rpc(RPC, "eth_getTransactionCount", [me, "latest"]);
      if (c.error) return { skipped: "rpc busy" };
      if (Number(c.result) <= pend.nonce) {
        if (!(await broadcast(pend.raw))) return { skipped: "pending tx not accepted yet", nonce: pend.nonce };
        return { rebroadcast: pend.nonce };
      }
      await kv.delete("ag:pend");
    }
    const n = Number((await call(env.VEILNET, "threadCount", [me]))[0]);
    let i = Number((await kv.get("ag:i")) || 0);
    if (i >= n) return { idle: true, n };
    const [ids, msgs] = await call(env.VEILNET, "thread", [me, i, Math.min(BATCH, n - i)]);
    const day = new Date(now).toISOString().slice(0, 10);
    let nonce = null, gasPrice = null;
    for (let k = 0; k < msgs.length; k++, i++) {
      const m = msgs[k];
      const from = m.from;
      if (from.toLowerCase() === me.toLowerCase()) { await kv.put("ag:i", String(i + 1)); continue; }
      const tier = tierFor(await velumBalance(env, from).catch(() => 0n));
      const dk = tier ? `ag:h:${day}` : `ag:d:${day}`, sk = `ag:s:${day}:${from.toLowerCase()}`;
      const dayN = Number((await kv.get(dk)) || 0), senderN = Number((await kv.get(sk)) || 0);
      const perSender = tier ? tier.agent : PER_SENDER_DAY, perDay = tier ? HOLDER_PER_DAY : PER_DAY;
      const [their] = await call(env.VEILNET, "keyOf", [from]);
      const b = getBytes(m.ciphertext);
      const pt = b.length > 24 && nacl.box.open(b.slice(24), b.slice(0, 24), getBytes(their), kp.secretKey);
      if (!pt || dayN >= perDay || senderN >= perSender) {
        done.push({ id: Number(ids[k]), skipped: !pt ? "undecryptable" : "limit" });
        await kv.put("ag:i", String(i + 1));
        continue;
      }
      const reply = await answer(env, new TextDecoder().decode(pt));
      const nb = nacl.randomBytes(24);
      const ct = concat([nb, nacl.box(new TextEncoder().encode(reply), nb, getBytes(their), kp.secretKey)]);
      const data = VN.encodeFunctionData("send", [from, ct]);
      if (nonce === null) {
        const [a, g] = await Promise.all([rpc(RPC, "eth_getTransactionCount", [me, "pending"]), rpc(RPC, "eth_gasPrice", [])]);
        if (a.error || g.error) throw new Error("rpc busy");
        nonce = Number(a.result); gasPrice = (BigInt(g.result) * 13n) / 10n;
      }
      const est = await rpc(RPC, "eth_estimateGas", [{ from: me, to: env.VEILNET, data }]);
      if (est.error) throw new Error("estimate: " + est.error.message);
      const raw = await w.signTransaction({ type: 0, chainId: CHAIN_ID, nonce, gasPrice, gasLimit: (BigInt(est.result) * 12n) / 10n, to: env.VEILNET, data, value: 0n });
      const sent = await broadcast(raw);
      if (!sent) await kv.put("ag:pend", JSON.stringify({ nonce, raw }), { expirationTtl: 3600 });
      nonce++;
      await kv.put("ag:i", String(i + 1));
      await kv.put(dk, String(dayN + 1), { expirationTtl: 172800 });
      await kv.put(sk, String(senderN + 1), { expirationTtl: 172800 });
      done.push({ id: Number(ids[k]), to: from, sent });
      if (!sent) break;
    }
    return { done };
  } finally {
    await kv.delete("ag:lock");
  }
}
