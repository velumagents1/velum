import { ethers } from "ethers";
import * as snarkjs from "snarkjs";
import nacl from "tweetnacl";
import { newNote, encodeNote, decodeNote, spendInputs, prove, fetchCommitments, POOL_ABI } from "./v402-core.js";

export { newNote, encodeNote, decodeNote };

export const ELYSIUM = {
  chainId: 99901,
  rpc: ["https://rpc.elysium.kinetiq.xyz", "https://rpc.elysp.com", "https://rpc-live.elysp.com"],
  explorer: "https://elyscan.live",
  base: "https://velumagents.com",
  veilnet: "0x3Ce4152e172c6ed3AdFc049151CAf195D626C392",
  credits: "0x2012f966F0eEa886DC21bfa2F7A5d8A3Ca9f1839",
  v402Pool: "0x1f5a8637e8DF8Fd28B4C77377a09d381B03D26a6",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function elysiumProvider(rpc = ELYSIUM.rpc, chainId = ELYSIUM.chainId) {
  const urls = [].concat(rpc);
  const mk = (u) => new ethers.JsonRpcProvider(u, chainId, { staticNetwork: true, batchMaxCount: 1 });
  if (urls.length === 1) return mk(urls[0]);
  return new ethers.FallbackProvider(urls.map((u, i) => ({ provider: mk(u), priority: i + 1, weight: 1, stallTimeout: 2500 })), chainId, { quorum: 1 });
}

/** v402: pay x402-style endpoints from a shielded pool. Notes are bearer secrets: persist them yourself via onNotes. */
export class V402 {
  constructor({ signer, provider, notes = [], onNotes, base = ELYSIUM.base, artifacts, fetch: f } = {}) {
    this.signer = signer;
    this.provider = provider || signer?.provider || elysiumProvider();
    this._notes = [...notes];
    this.onNotes = onNotes;
    this.base = base;
    this.artifacts = artifacts;
    this._fetch = f || globalThis.fetch.bind(globalThis);
  }
  get notes() { return [...this._notes]; }
  addNote(note) { decodeNote(note); if (!this._notes.includes(note)) { this._notes.push(note); this.onNotes?.(this.notes); } }
  _drop(note) { this._notes = this._notes.filter((n) => n !== note); this.onNotes?.(this.notes); }
  pool(address) { return new ethers.Contract(address, POOL_ABI, this.provider); }

  async config() { return (await this._fetch(this.base + "/api/v402")).json(); }

  /** Deposit one note into the pool. Returns the note string (save it before anything else). */
  async deposit({ pool, chainId = ELYSIUM.chainId } = {}) {
    if (!this.signer) throw new Error("deposit needs a signer");
    pool = pool || (await this.config()).pool;
    const p = new ethers.Contract(pool, POOL_ABI, this.signer);
    const denomination = await p.denomination();
    const n = newNote();
    const note = encodeNote(n, chainId, pool);
    this.addNote(note);
    const tx = await p.deposit(n.commitment, { value: denomination });
    await tx.wait();
    return note;
  }

  /** Unspent, deposited notes for a pool. */
  async unspent(pool) {
    const out = [];
    for (const note of this._notes) {
      const d = decodeNote(note);
      if (pool && d.pool !== pool.toLowerCase()) continue;
      const c = this.pool(d.pool);
      if (await c.spent(d.nullifierHash)) { this._drop(note); continue; }
      if (await c.committed(d.commitment)) out.push(note);
    }
    return out;
  }

  async _artifacts() {
    if (!this._art) {
      const a = this.artifacts || {};
      const get = async (x, path) => (x instanceof Uint8Array || typeof x === "string" && !/^https?:/.test(x)) ? x : new Uint8Array(await (await this._fetch(x || this.base + path)).arrayBuffer());
      this._art = [await get(a.wasm, "/zk/v402-withdraw.wasm"), await get(a.zkey, "/zk/v402-withdraw.zkey")];
    }
    return this._art;
  }

  /** Spend one note to satisfy a v402 payment requirement. Returns { tx, header }. */
  async pay(req) {
    const [note] = await this.unspent(req.pool);
    if (!note) throw new Error("No unspent v402 note for pool " + req.pool);
    const leaves = await fetchCommitments(this.pool(req.pool));
    const inputs = spendInputs(decodeNote(note), leaves, { recipient: req.payTo, relayer: req.relayer, fee: req.relayerFee, memo: req.memo });
    const [wasm, zkey] = await this._artifacts();
    const proof = await prove(snarkjs, inputs, wasm, zkey);
    const hint = {};
    try { hint.nonce = await this.provider.getTransactionCount(req.relayer, "pending"); hint.gasPrice = String((await this.provider.getFeeData()).gasPrice || ""); } catch (_) {}
    let d;
    for (let i = 0; i < 5; i++) {
      const r = await this._fetch(req.relay, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...proof, hint }) });
      d = await r.json();
      if (r.status !== 503) break;
      await sleep(2500);
    }
    if (!d.tx) throw new Error((d.error || "Relay failed") + (d.detail ? ": " + d.detail : ""));
    if (d.raw) { try { await this.provider.broadcastTransaction(d.raw); } catch (e) { if (d.sendError && !/already known|nonce too low/i.test(String(e.message))) throw new Error("Relayer could not submit: " + d.sendError); } }
    if (d.status === "pending") await this.provider.waitForTransaction(d.tx, 1, 120000);
    else if (d.status !== "success") throw new Error("Payment reverted: " + d.tx);
    this._drop(note);
    const header = Buffer.from(JSON.stringify({ x402Version: 1, scheme: "v402", tx: d.tx, memo: req.memo })).toString("base64");
    return { tx: d.tx, header };
  }

  /** fetch() that pays 402 Payment Required responses with v402 automatically. Body must be re-sendable (string/JSON). */
  async fetch(url, init = {}) {
    const r = await this._fetch(url, init);
    if (r.status !== 402) return r;
    const body = await r.clone().json().catch(() => null);
    const req = body?.accepts?.find((a) => a.scheme === "v402");
    if (!req) return r;
    const { tx, header } = await this.pay(req);
    let out;
    for (let i = 0; i < 10; i++) {
      out = await this._fetch(url, { ...init, headers: { ...(init.headers || {}), "x-payment": header } });
      if (out.status !== 402 && out.status !== 503) break;
      const e = await out.clone().json().catch(() => ({}));
      if (out.status !== 503 && !/not found|not confirmed/i.test(e.error || "")) break;
      await sleep(3000);
    }
    out.v402 = { tx };
    return out;
  }
}

/** Velum AI: anonymous LLM gateway. The access key is a random secret; HYPE credits are bound to sha256(key). */
export class VelumAI {
  constructor({ key, base = ELYSIUM.base, fetch: f } = {}) {
    this.key = (key || ethers.hexlify(ethers.randomBytes(32)).slice(2)).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(this.key)) throw new Error("key must be 32 bytes hex");
    this.base = base;
    this._fetch = f || globalThis.fetch.bind(globalThis);
  }
  get account() { return ethers.sha256("0x" + this.key); }
  async info() { return (await this._fetch(this.base + "/api/chat", { headers: { "x-velum-key": this.key } })).json(); }
  async balance() { const i = await this.info(); return { balance: BigInt(i.balance || 0), remaining: i.remaining }; }
  async models() { return (await this.info()).models; }

  /** Top up HYPE credits from any wallet. The wallet is not linked to prompts, only to this deposit. */
  async topUp(signer, amountEther) {
    const c = new ethers.Contract(ELYSIUM.credits, ["function deposit(bytes32 account) payable"], signer);
    const tx = await c.deposit(this.account, { value: ethers.parseEther(String(amountEther)) });
    await tx.wait();
    return tx.hash;
  }

  async *stream({ model = "llama-3.3-70b", messages, prompt } = {}) {
    messages = messages || [{ role: "user", content: prompt }];
    const r = await this._fetch(this.base + "/api/chat", { method: "POST", headers: { "content-type": "application/json", "x-velum-key": this.key }, body: JSON.stringify({ model, messages }) });
    if (!r.ok) { const e = await r.json().catch(() => ({})); const err = new Error(e.error || `Velum AI ${r.status}`); err.status = r.status; throw err; }
    const dec = new TextDecoder(); let buf = "";
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return;
        try { const t = JSON.parse(data).choices?.[0]?.delta?.content; if (t) yield t; } catch {}
      }
    }
  }
  async chat(opts) { let s = ""; for await (const t of this.stream(opts)) s += t; return s; }
}

export const VEILNET_ABI = [
  "function keyOf(address) view returns (bytes32)",
  "function registerKey(bytes32 key)",
  "function send(address to, bytes ciphertext) returns (uint256)",
  "function threadCount(address) view returns (uint256)",
  "function thread(address who,uint256 start,uint256 limit) view returns (uint256[] ids, tuple(address from,address to,uint64 timestamp,bytes ciphertext)[] out)",
];
const KEY_MSG = "Velum Veilnet encryption key v1\n\nSigning derives your private messaging key. It costs no gas and never leaves this browser.";

/** Veilnet: end-to-end encrypted agent messaging (NaCl box). Same keys as velumagents.com/veilnet. */
export class Veilnet {
  constructor({ signer, provider, address = ELYSIUM.veilnet } = {}) {
    if (!signer) throw new Error("Veilnet needs a signer");
    this.signer = signer;
    this.provider = provider || signer.provider || elysiumProvider();
    this.c = new ethers.Contract(address, VEILNET_ABI, signer);
    this.r = new ethers.Contract(address, VEILNET_ABI, this.provider);
    this._keys = new Map();
  }
  async unlock() {
    const sig = await this.signer.signMessage(KEY_MSG);
    this.kp = nacl.box.keyPair.fromSecretKey(ethers.getBytes(ethers.keccak256(sig)));
    this.me = ethers.getAddress(await this.signer.getAddress());
    return ethers.hexlify(this.kp.publicKey);
  }
  async publishKey() {
    if (!this.kp) await this.unlock();
    const pub = ethers.hexlify(this.kp.publicKey);
    if ((await this.r.keyOf(this.me)) === pub) return null;
    const tx = await this.c.registerKey(pub); await tx.wait(); return tx.hash;
  }
  async keyOf(a) {
    const k = a.toLowerCase();
    if (!this._keys.has(k)) { const v = await this.r.keyOf(a); if (v === ethers.ZeroHash) return null; this._keys.set(k, v); }
    return this._keys.get(k);
  }
  async send(to, text) {
    if (!this.kp) await this.unlock();
    const their = await this.keyOf(to);
    if (!their) throw new Error(to + " has not published a Veilnet key");
    const nonce = nacl.randomBytes(24);
    const ct = ethers.concat([nonce, nacl.box(new TextEncoder().encode(text), nonce, ethers.getBytes(their), this.kp.secretKey)]);
    const tx = await this.c.send(to, ct); await tx.wait(); return tx.hash;
  }
  /** Decrypted messages to or from this wallet, optionally filtered by peer. */
  async inbox({ peer, start = 0, limit = 100 } = {}) {
    if (!this.kp) await this.unlock();
    const [ids, out] = await this.r.thread(this.me, start, limit);
    const res = [];
    for (let i = 0; i < out.length; i++) {
      const m = out[i];
      const other = m.from.toLowerCase() === this.me.toLowerCase() ? m.to : m.from;
      if (peer && other.toLowerCase() !== peer.toLowerCase()) continue;
      const key = await this.keyOf(other);
      const b = ethers.getBytes(m.ciphertext);
      const pt = key && nacl.box.open(b.slice(24), b.slice(0, 24), ethers.getBytes(key), this.kp.secretKey);
      res.push({ id: Number(ids[i]), from: m.from, to: m.to, timestamp: Number(m.timestamp), text: pt ? new TextDecoder().decode(pt) : null });
    }
    return res;
  }
}

export const CALL_ABI = {
  erc20: ["function allowance(address,address) view returns (uint256)", "function nonces(address) view returns (uint256)", "function balanceOf(address) view returns (uint256)"],
};
const AUTH_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
  ],
};
const PERMIT_TYPES = {
  Permit: [
    { name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
  ],
};

/** Velum Call: pay x402 "exact" USDC endpoints on Elysium through VelumPay (gasless; the facilitator submits). */
export class VelumCall {
  constructor({ signer, provider, base = ELYSIUM.base, permitBudget = 10_000_000n, fetch: f } = {}) {
    this.signer = signer;
    this.provider = provider || signer?.provider || elysiumProvider();
    this.base = base;
    this.permitBudget = BigInt(permitBudget);
    this._fetch = f || globalThis.fetch.bind(globalThis);
  }

  async config() { return (await this._fetch(this.base + "/api/call")).json(); }
  async services() { return (await (await this._fetch(this.base + "/api/call/services")).json()).services; }

  /** Build the base64 X-PAYMENT header for one requirement from a 402 response. */
  async sign(req) {
    if (!this.signer) throw new Error("VelumCall needs a signer");
    if (req.scheme !== "exact" || req.network !== "elysium") throw new Error("Not an Elysium exact requirement");
    const me = await this.signer.getAddress();
    const chainId = Number(req.extra?.chainId || ELYSIUM.chainId);
    const pay = req.extra?.verifyingContract;
    if (!pay) throw new Error("Requirement has no VelumPay contract");
    const value = BigInt(req.maxAmountRequired);
    const usdc = new ethers.Contract(req.asset, CALL_ABI.erc20, this.provider);
    const payload = {};
    if ((await usdc.allowance(me, pay)) < value) {
      const pv = value > this.permitBudget ? value : this.permitBudget;
      const deadline = Math.floor(Date.now() / 1000) + 3600;
      const pd = req.extra?.permitDomain || { name: "USDC", version: "1" };
      const sig = await this.signer.signTypedData({ name: pd.name, version: pd.version, chainId, verifyingContract: req.asset }, PERMIT_TYPES,
        { owner: me, spender: pay, value: pv, nonce: await usdc.nonces(me), deadline });
      payload.permit = { value: pv.toString(), deadline: String(deadline), signature: sig };
    }
    const authorization = {
      from: me, to: ethers.getAddress(req.payTo), value: value.toString(), validAfter: "0",
      validBefore: String(Math.floor(Date.now() / 1000) + Math.min(Number(req.maxTimeoutSeconds || 300), 300)),
      nonce: ethers.hexlify(ethers.randomBytes(32)),
    };
    payload.authorization = authorization;
    payload.signature = await this.signer.signTypedData({ name: req.extra?.name || "VelumPay", version: req.extra?.version || "1", chainId, verifyingContract: pay }, AUTH_TYPES, authorization);
    return Buffer.from(JSON.stringify({ x402Version: 1, scheme: "exact", network: "elysium", payload })).toString("base64");
  }

  /** fetch() that pays 402 Payment Required responses in USDC automatically, up to maxValue (base units). */
  async fetch(url, init = {}, { maxValue = 1_000_000n } = {}) {
    const r = await this._fetch(url, init);
    if (r.status !== 402) return r;
    const body = await r.clone().json().catch(() => null);
    const req = body?.accepts?.find((a) => a.scheme === "exact" && a.network === "elysium");
    if (!req) return r;
    if (BigInt(req.maxAmountRequired) > BigInt(maxValue)) throw new Error(`Price ${req.maxAmountRequired} exceeds maxValue ${maxValue}`);
    const header = await this.sign(req);
    let out;
    for (let i = 0; i < 4; i++) {
      out = await this._fetch(url, { ...init, headers: { ...(init.headers || {}), "x-payment": header } });
      if (out.status !== 503) break;
      await sleep(2500);
    }
    const pr = out.headers.get("x-payment-response");
    if (pr) out.payment = JSON.parse(Buffer.from(pr, "base64").toString());
    return out;
  }

  /** List an endpoint in the Velum Call directory. It must answer 402 with an Elysium exact requirement. */
  async list({ name, url, method = "POST", description = "" }) {
    const issued = new Date().toISOString();
    const s = { name, url, method, description };
    const signature = await this.signer.signMessage(`Velum Call listing\n\nName: ${name}\nURL: ${url}\nMethod: ${method}\nDescription: ${description}\nIssued: ${issued}`);
    const r = await this._fetch(this.base + "/api/call/services", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...s, issued, signature }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "Listing failed");
    return d.service;
  }

  async remove(url) {
    const issued = new Date().toISOString();
    const signature = await this.signer.signMessage(`Velum Call remove\n\nURL: ${url}\nIssued: ${issued}`);
    const r = await this._fetch(this.base + "/api/call/services/remove", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url, issued, signature }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "Remove failed");
    return d;
  }
}

// Velum Router: OpenAI-compatible LLM endpoint. Use any OpenAI client with { baseURL: router.baseURL, apiKey }.
export class VelumRouter {
  constructor({ signer, provider, base = ELYSIUM.base, fetch: f } = {}) {
    this.signer = signer;
    this.base = base;
    this.baseURL = base + "/api/router/v1";
    this._fetch = f || globalThis.fetch.bind(globalThis);
    this.call = signer ? new VelumCall({ signer, provider, base, fetch: f }) : null;
    this.key = null;
  }
  async createKey() {
    if (!this.signer) throw new Error("VelumRouter: signer required");
    const address = await this.signer.getAddress();
    const issued = new Date().toISOString();
    const signature = await this.signer.signMessage(`Velum Router key\n\nAddress: ${address}\nIssued: ${issued}`);
    const r = await this._fetch(this.baseURL + "/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address, issued, signature }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "createKey failed");
    this.key = d.key;
    return d.key;
  }
  async me(key = this.key) { return (await this._fetch(this.baseURL + "/me", { headers: { authorization: "Bearer " + key } })).json(); }
  async models() { return (await (await this._fetch(this.baseURL + "/models")).json()).data; }
  async topup(amount = 1) {
    if (!this.call) throw new Error("VelumRouter: signer required");
    const r = await this.call.fetch(this.base + "/api/router/topup?amount=" + amount, { method: "POST" }, { maxValue: BigInt(amount) * 1_000_000n });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "topup failed");
    return { ...d, transaction: r.payment?.transaction };
  }
  async chat(body, key = this.key) {
    const r = await this._fetch(this.baseURL + "/chat/completions", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error?.message || "chat failed");
    return d;
  }
}
