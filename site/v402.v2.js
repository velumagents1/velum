import { ethers } from "/vendor/ethers-6.13.4.min.js";
import { newNote, encodeNote, decodeNote, spendInputs, prove, fetchCommitments, POOL_ABI } from "/v402.core.v1.js";

const CFG = Object.assign({ chainId: 99901, chainHex: "0x1863d", name: "Elysium", rpc: "https://rpc.elysium.kinetiq.xyz", explorer: "https://elyscan.live", api: "" }, window.VELUM_CFG || {});
const $ = (id) => document.getElementById(id);
const short = (a) => a.slice(0, 8) + "…" + a.slice(-6);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const KEY = "velum:v402:notes";
const rpcs = [CFG.rpc, "https://rpc.elysp.com", "https://rpc-live.elysp.com"].filter((u, i, a) => a.indexOf(u) === i);
const reader = rpcs.length > 1
  ? new ethers.FallbackProvider(rpcs.map((u, i) => ({ provider: new ethers.JsonRpcProvider(u, CFG.chainId, { staticNetwork: true, batchMaxCount: 1 }), priority: i + 1, weight: 1, stallTimeout: 2500 })), CFG.chainId, { quorum: 1 })
  : new ethers.JsonRpcProvider(CFG.rpc, CFG.chainId, { staticNetwork: true });
const S = { cfg: null, pool: null, signer: null, me: null, busy: false };

function toast(t) { const el = $("toast"); el.textContent = t; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 2600); }
function err(e) { const m = e?.shortMessage || e?.info?.error?.message || e?.message || String(e); toast(m.length > 120 ? m.slice(0, 120) + "…" : m); console.error(e); }
const hype = (w) => `${ethers.formatEther(w)} HYPE`;
const load = () => JSON.parse(localStorage.getItem(KEY) || "[]");
const save = (n) => localStorage.setItem(KEY, JSON.stringify(n));
function upd(str, patch) { const n = load(); const i = n.findIndex((x) => x.note === str); if (i >= 0) { Object.assign(n[i], patch); save(n); } }
function log(html, cls = "") { const li = document.createElement("li"); li.innerHTML = html; if (cls) li.className = cls; $("log").append(li); return li; }

async function ensureChain(eth) {
  try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CFG.chainHex }] }); }
  catch (e) {
    if (e.code !== 4902 && e?.data?.originalError?.code !== 4902) throw e;
    await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: CFG.chainHex, chainName: CFG.name, nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: [CFG.rpc], blockExplorerUrls: [CFG.explorer] }] });
  }
}
async function connect() {
  const eth = window.ethereum;
  if (!eth) return toast("No wallet found. Install MetaMask or Rabby.");
  try {
    const [acc] = await eth.request({ method: "eth_requestAccounts" });
    await ensureChain(eth);
    S.signer = await new ethers.BrowserProvider(eth, "any").getSigner(acc);
    S.me = ethers.getAddress(acc);
    $("connect").textContent = short(S.me);
    $("depbtn").disabled = false;
    eth.on?.("accountsChanged", () => location.reload());
  } catch (e) { err(e); }
}

async function refreshNotes() {
  const notes = load();
  for (const n of notes) {
    if (n.status === "spent") continue;
    try {
      const d = decodeNote(n.note);
      if (await S.pool.spent(d.nullifierHash)) n.status = "spent";
      else if (await S.pool.committed(d.commitment)) n.status = "unspent";
    } catch {}
  }
  save(notes); render();
}
function render() {
  const notes = load().filter((n) => n.pool === S.cfg?.pool.toLowerCase());
  const live = notes.filter((n) => n.status === "unspent").length;
  $("st-1").classList.toggle("done", notes.length > 0);
  $("st-2").classList.toggle("done", live > 0);
  $("st-2-s").textContent = live ? `${live} unspent note${live > 1 ? "s" : ""} here` : "Stored only in this browser";
  $("paybtn").disabled = !live || S.busy;
  $("notes").innerHTML = notes.length ? "" : '<p class="mm-empty mono">No notes yet.</p>';
  for (const n of notes.slice().reverse()) {
    const el = document.createElement("div");
    el.className = "v4-note " + n.status;
    el.innerHTML = `<span class="tag s">${n.status.toUpperCase()}</span><b title="${esc(n.commitment)}">${esc(short(n.commitment))}</b><button class="btn btn-dark">Copy</button>`;
    el.querySelector("button").onclick = async () => { await navigator.clipboard.writeText(n.note).catch(() => {}); toast("Note copied. Keep it secret."); };
    $("notes").append(el);
  }
}

async function deposit() {
  if (S.busy || !S.signer) return;
  S.busy = true; $("depbtn").disabled = true;
  const note = newNote();
  const str = encodeNote(note, CFG.chainId, S.cfg.pool);
  const commitment = ethers.toBeHex(note.commitment, 32);
  save([...load(), { note: str, pool: S.cfg.pool.toLowerCase(), commitment, status: "pending" }]);
  render();
  try {
    toast("Confirm in your wallet…");
    const tx = await new ethers.Contract(S.cfg.pool, POOL_ABI, S.signer).deposit(note.commitment, { value: S.cfg.denomination });
    upd(str, { tx: tx.hash });
    toast("Depositing…");
    await tx.wait();
    upd(str, { status: "unspent" });
    toast("Note deposited");
  } catch (e) {
    if (!(await S.pool.committed(note.commitment).catch(() => false))) save(load().filter((n) => n.note !== str));
    err(e);
  } finally { S.busy = false; $("depbtn").disabled = !S.signer; await refreshNotes(); }
}

function importNote(ev) {
  ev.preventDefault();
  try {
    const d = decodeNote($("impnote").value);
    if (d.pool !== S.cfg.pool.toLowerCase()) throw new Error("Note belongs to a different pool");
    const str = $("impnote").value.trim().toLowerCase();
    if (!load().some((n) => n.note === str)) save([...load(), { note: str, pool: d.pool, commitment: ethers.toBeHex(d.commitment, 32), status: "pending" }]);
    $("impnote").value = ""; refreshNotes(); toast("Note imported");
  } catch (e) { err(e); }
}

async function pay() {
  const prompt = $("q").value.trim();
  if (!prompt) return toast("Type a question first");
  const entry = load().find((n) => n.pool === S.cfg.pool.toLowerCase() && n.status === "unspent");
  if (!entry || S.busy) return;
  S.busy = true; render();
  $("log").innerHTML = ""; $("answer").hidden = true; $("rawwrap").hidden = true;
  const api = CFG.api + "/api/v402/ask";
  try {
    let r = await fetch(api, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt }) });
    if (r.status !== 402) throw new Error(`Expected 402, got ${r.status}`);
    const reqs = await r.json();
    const q = reqs.accepts.find((a) => a.scheme === "v402");
    $("raw").textContent = JSON.stringify(reqs, null, 2); $("rawwrap").hidden = false;
    log(`402 Payment Required · ${hype(q.maxAmountRequired)} to ${short(q.payTo)} · memo ${short(q.memo)}`);
    const note = decodeNote(entry.note);
    const li = log("Building Merkle proof from pool deposits…");
    const leaves = await fetchCommitments(S.pool);
    li.textContent = `Pool has ${leaves.length} deposit${leaves.length > 1 ? "s" : ""}: your note hides among them`;
    const t = Date.now();
    const pl = log("Generating zero-knowledge proof in your browser…");
    const proof = await prove(window.snarkjs, spendInputs(note, leaves, { recipient: q.payTo, relayer: q.relayer, fee: q.relayerFee, memo: q.memo }), S.cfg.wasm, S.cfg.zkey);
    pl.textContent = `Proof ready in ${((Date.now() - t) / 1000).toFixed(1)}s`;
    const sl = log("Relayer submitting payment…");
    const hint = {};
    try { hint.nonce = await reader.getTransactionCount(q.relayer, "pending"); hint.gasPrice = String((await reader.getFeeData()).gasPrice || ""); } catch (_) {}
    let rd;
    for (let i = 0; i < 5; i++) {
      const rr = await fetch(CFG.api + "/api/v402/relay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...proof, hint }) });
      rd = await rr.json();
      if (rr.status !== 503) break;
      sl.textContent = "Relayer busy, retrying…";
      await new Promise((r) => setTimeout(r, 2500));
    }
    if (!rd.tx) throw new Error(rd.error || "Relay failed");
    if (rd.raw) { try { await reader.broadcastTransaction(rd.raw); } catch (e) { if (rd.sendError && !/already known|nonce too low/i.test(String(e.message))) throw new Error("Relayer could not submit: " + rd.sendError); } }
    if (rd.status === "pending") { sl.textContent = "Waiting for payment to confirm…"; await reader.waitForTransaction(rd.tx, 1, 90000); }
    else if (rd.status !== "success") throw new Error("Payment reverted");
    sl.innerHTML = `Paid by relayer: <a href="${CFG.explorer}/tx/${rd.tx}" target="_blank" rel="noopener">${short(rd.tx)}</a>`;
    sl.className = "ok";
    upd(entry.note, { status: "spent", spentTx: rd.tx });
    const header = btoa(JSON.stringify({ x402Version: 1, scheme: "v402", tx: rd.tx, memo: q.memo }));
    let d;
    for (let i = 0; i < 10; i++) {
      r = await fetch(api, { method: "POST", headers: { "content-type": "application/json", "x-payment": header }, body: JSON.stringify({ prompt }) });
      d = await r.json();
      if (r.ok || (r.status !== 503 && !/not found onchain/i.test(d.error || ""))) break;
      await new Promise((s) => setTimeout(s, 3000));
    }
    if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
    log("200 OK · merchant verified the payment onchain", "ok");
    $("answer").textContent = d.answer; $("answer").hidden = false;
    $("st-3").classList.add("done"); $("st-3-s").textContent = "Paid without your wallet";
  } catch (e) { log(esc(e.message || String(e)), "bad"); err(e); }
  finally { S.busy = false; await refreshNotes(); }
}

$("connect").onclick = connect;
$("depbtn").onclick = deposit;
$("paybtn").onclick = pay;
$("imp").onsubmit = importNote;
$("burger").onclick = () => { $("burger").classList.toggle("open"); $("links").classList.toggle("open"); };

(async () => {
  const r = await fetch(CFG.api + "/api/v402").catch(() => null);
  if (!r || !r.ok) {
    $("connect").textContent = "Launching soon"; $("connect").disabled = true;
    $("notice").hidden = false; $("pill").lastChild.textContent = "COMING TO ELYSIUM";
    $("foot").textContent = `v402 pool deployment to ${CFG.name} mainnet (chain ${CFG.chainId}) is in progress.`;
    document.querySelectorAll("textarea,input").forEach((x) => (x.disabled = true));
    return;
  }
  S.cfg = await r.json();
  S.pool = new ethers.Contract(S.cfg.pool, POOL_ABI, reader);
  $("depbtn").innerHTML = `Deposit ${hype(S.cfg.denomination)} note <span class="arr">→</span>`;
  $("price").textContent = `${hype(S.cfg.denomination)} / ANSWER`;
  $("foot").innerHTML = `<a href="${CFG.explorer}/address/${S.cfg.pool}" target="_blank" rel="noopener">v402 pool</a> on ${CFG.name} (chain ${CFG.chainId}) · Groth16 over BN254, Poseidon Merkle tree (depth 20) · relayer fee ${hype(S.cfg.relayerFee)} · notes never leave this browser.`;
  render();
  await refreshNotes();
  if (window.ethereum?.selectedAddress) connect();
})();
