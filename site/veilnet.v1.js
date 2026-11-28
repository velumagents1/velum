import { ethers } from "/vendor/ethers-6.13.4.min.js";

const CFG = {
  chainId: 99901,
  chainHex: "0x1863d",
  name: "Elysium",
  rpc: "https://rpc.elysium.kinetiq.xyz",
  explorer: "https://elyscan.live",
  veilnet: "0x3Ce4152e172c6ed3AdFc049151CAf195D626C392",
};
const ABI = [
  "function keyOf(address) view returns (bytes32)",
  "function registerKey(bytes32 key)",
  "function send(address to, bytes ciphertext) returns (uint256)",
  "function threadCount(address) view returns (uint256)",
  "function thread(address who,uint256 start,uint256 limit) view returns (uint256[] ids, tuple(address from,address to,uint64 timestamp,bytes ciphertext)[] out)",
];
const KEY_MSG = "Velum Veilnet encryption key v1\n\nSigning derives your private messaging key. It costs no gas and never leaves this browser.";
const nacl = window.nacl;
const $ = (id) => document.getElementById(id);
const AGENT = "0xF96E0897D5bE61edD8e1A7855ACc7faBC95bCA1d";
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);

const rpcs = [CFG.rpc, "https://rpc.elysp.com", "https://rpc-live.elysp.com"].filter((u, i, a) => a.indexOf(u) === i);
const reader = rpcs.length > 1
  ? new ethers.FallbackProvider(rpcs.map((u, i) => ({ provider: new ethers.JsonRpcProvider(u, CFG.chainId, { staticNetwork: true, batchMaxCount: 1 }), priority: i + 1, weight: 1, stallTimeout: 2500 })), CFG.chainId, { quorum: 1 })
  : new ethers.JsonRpcProvider(CFG.rpc, CFG.chainId, { staticNetwork: true });
const ro = new ethers.Contract(CFG.veilnet, ABI, reader);
const LIVE = CFG.veilnet !== ethers.ZeroAddress;
const S = { me: null, signer: null, kp: null, peer: null, msgs: [], keys: new Map(), timer: null };

function toast(t) { const el = $("toast"); el.textContent = t; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 2600); }
function err(e) { const m = e?.shortMessage || e?.info?.error?.message || e?.message || String(e); toast(m.length > 120 ? m.slice(0, 120) + "…" : m); console.error(e); }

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
    const bp = new ethers.BrowserProvider(eth, "any");
    S.signer = await bp.getSigner(acc);
    S.me = ethers.getAddress(acc);
    $("connect").textContent = short(S.me);
    $("st-connect").classList.add("done"); $("st-connect-s").textContent = short(S.me);
    $("unlock").disabled = false;
    const bal = await reader.getBalance(S.me);
    $("me").textContent = `${short(S.me)} · ${Number(ethers.formatEther(bal)).toFixed(4)} HYPE`;
    const cached = sessionStorage.getItem("veilnet:" + S.me);
    if (cached) await unlockWith(cached);
    eth.on?.("accountsChanged", () => location.reload());
    eth.on?.("chainChanged", () => location.reload());
  } catch (e) { err(e); }
}

async function unlockWith(sig) {
  const seed = ethers.getBytes(ethers.keccak256(sig));
  S.kp = nacl.box.keyPair.fromSecretKey(seed);
  sessionStorage.setItem("veilnet:" + S.me, sig);
  $("st-unlock").classList.add("done"); $("st-unlock-s").textContent = "Key ready in this tab";
  $("unlock").disabled = true;
  await checkRegistered();
  await refresh();
  clearInterval(S.timer); S.timer = setInterval(refresh, 6000);
}

async function unlock() {
  try { await unlockWith(await S.signer.signMessage(KEY_MSG)); } catch (e) { err(e); }
}

const myPub = () => ethers.hexlify(S.kp.publicKey);

async function checkRegistered() {
  const k = await ro.keyOf(S.me);
  const ok = k.toLowerCase() === myPub().toLowerCase();
  $("register").disabled = ok;
  $("register").textContent = k === ethers.ZeroHash ? "Publish key" : ok ? "Key published" : "Update key";
  $("st-register").classList.toggle("done", ok);
  $("st-register-s").textContent = ok ? "Reachable at " + short(S.me) : "One tx, so others can reach you";
  setComposer();
  return ok;
}

async function register() {
  try {
    const c = new ethers.Contract(CFG.veilnet, ABI, S.signer);
    toast("Confirm in your wallet…");
    const tx = await c.registerKey(myPub());
    toast("Publishing key…");
    await tx.wait();
    S.keys.set(S.me.toLowerCase(), myPub());
    await checkRegistered();
    toast("Key published");
  } catch (e) { err(e); }
}

async function keyOf(a) {
  const k = a.toLowerCase();
  if (!S.keys.has(k)) { const v = await ro.keyOf(a); if (v !== ethers.ZeroHash) S.keys.set(k, v); else return null; }
  return S.keys.get(k);
}

function encrypt(text, theirKey) {
  const nonce = nacl.randomBytes(24);
  const box = nacl.box(new TextEncoder().encode(text), nonce, ethers.getBytes(theirKey), S.kp.secretKey);
  return ethers.concat([nonce, box]);
}
function decrypt(ct, theirKey) {
  const b = ethers.getBytes(ct);
  const out = nacl.box.open(b.slice(24), b.slice(0, 24), ethers.getBytes(theirKey), S.kp.secretKey);
  return out ? new TextDecoder().decode(out) : null;
}

// The agent's replies are signed by the Worker; your browser helps broadcast them, as v402 does.
async function nudgeAgent() {
  if (S.nudging || !(S.peer === AGENT || (S.agentUntil || 0) > Date.now())) return;
  S.nudging = true;
  try {
    const r = await fetch("/api/agent", { cache: "no-store" }).then((x) => x.json());
    if (r.pending) await fetch(CFG.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [r.pending] }) }).catch(() => {});
  } catch {} finally { S.nudging = false; }
}

async function refresh() {
  if (!S.kp) return;
  nudgeAgent();
  try {
    const n = Number(await ro.threadCount(S.me));
    if (n === S.msgs.length) return;
    const [ids, out] = await ro.thread(S.me, S.msgs.length, 200);
    for (let i = 0; i < ids.length; i++) {
      const m = out[i];
      const from = ethers.getAddress(m.from), to = ethers.getAddress(m.to);
      const peer = from === S.me ? to : from;
      const k = await keyOf(peer);
      S.msgs.push({ id: Number(ids[i]), from, to, peer, ts: Number(m.timestamp), ct: m.ciphertext, text: k ? decrypt(m.ciphertext, k) : null });
    }
    renderConvos(); renderMsgs();
  } catch (e) { console.error(e); }
}

function renderConvos() {
  const by = new Map();
  for (const m of S.msgs) by.set(m.peer, m);
  if (S.peer && !by.has(S.peer)) by.set(S.peer, null);
  const el = $("convos");
  if (!by.size) { el.innerHTML = '<p class="mm-empty mono">No messages yet.</p>'; return; }
  el.innerHTML = "";
  [...by.entries()].sort((a, b) => (b[1]?.id ?? 1e12) - (a[1]?.id ?? 1e12)).forEach(([p, last]) => {
    const b = document.createElement("button");
    b.className = "cv" + (p === S.peer ? " on" : "");
    b.innerHTML = `<b>${p === S.me ? "Notes to self" : p === AGENT ? "Velum agent" : short(p)}</b><small></small>`;
    b.querySelector("small").textContent = last ? (last.text ?? "[cannot decrypt]") : "New conversation";
    b.onclick = () => openPeer(p);
    el.appendChild(b);
  });
}

function renderMsgs() {
  const el = $("msgs"); const raw = $("raw").checked;
  el.innerHTML = "";
  if (!S.peer) return;
  const list = S.msgs.filter((m) => m.peer === S.peer);
  if (!list.length) { el.innerHTML = '<p class="mm-empty mono">No messages yet. Say gm.</p>'; }
  for (const m of list) {
    const d = document.createElement("div");
    d.className = "bub " + (m.from === S.me ? "out" : "in") + (raw ? " raw" : "") + (!raw && m.text == null ? " bad" : "");
    d.textContent = raw ? m.ct : (m.text ?? "[cannot decrypt: key changed]");
    const t = document.createElement("time");
    t.textContent = new Date(m.ts * 1000).toLocaleString() + " · #" + m.id;
    d.appendChild(t); el.appendChild(d);
  }
  el.scrollTop = el.scrollHeight;
}

async function openPeer(p) {
  S.peer = p;
  $("peer-label").textContent = p === S.me ? "Notes to self" : p === AGENT ? "Velum agent · " + short(p) : p;
  renderConvos(); renderMsgs(); setComposer();
  if (!(await keyOf(p))) toast("This address has not published a Veilnet key yet");
}

function setComposer() {
  const published = $("register").disabled;
  const ok = !!(S.kp && S.peer && published);
  $("text").disabled = !ok; $("sendbtn").disabled = !ok;
  $("text").placeholder = !S.kp ? "Unlock your key first" : published ? (S.peer ? "Write a message…" : "Open a conversation") : "Publish your key first";
}

async function send(e) {
  e.preventDefault();
  const text = $("text").value.trim();
  if (!text) return;
  try {
    const k = await keyOf(S.peer);
    if (!k) return toast("Recipient has no Veilnet key yet");
    const ct = encrypt(text, k);
    const c = new ethers.Contract(CFG.veilnet, ABI, S.signer);
    $("sendbtn").disabled = true;
    toast("Confirm in your wallet…");
    const tx = await c.send(S.peer, ct);
    $("text").value = "";
    toast("Sending…");
    await tx.wait();
    await refresh();
    if (S.peer === AGENT) { S.agentUntil = Date.now() + 240000; nudgeAgent(); toast("Sent. Velum agent replies in about a minute"); }
    else toast("Sent");
  } catch (e) { err(e); } finally { setComposer(); }
}

$("connect").onclick = () => (S.me || !LIVE ? null : connect());
$("unlock").onclick = unlock;
$("register").onclick = register;
$("composer").onsubmit = send;
$("raw").onchange = renderMsgs;
$("text").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composer").requestSubmit(); } });
$("agent").onclick = () => { if (!S.kp) return toast("Connect and unlock your key first"); openPeer(AGENT); if (!S.msgs.some((m) => m.peer === AGENT)) $("text").value = "gm, what is Velum?"; };
$("newchat").onsubmit = (e) => {
  e.preventDefault();
  const v = $("peer").value.trim();
  if (!ethers.isAddress(v)) return toast("Enter a valid 0x address");
  $("peer").value = ""; openPeer(ethers.getAddress(v));
};
$("burger").onclick = () => { $("burger").classList.toggle("open"); $("links").classList.toggle("open"); };
$("foot").innerHTML = `<a href="${CFG.explorer}/address/${CFG.veilnet}" target="_blank" rel="noopener">View contract</a> on ${CFG.name} (chain ${CFG.chainId}). Ciphertext = 24-byte nonce ‖ NaCl box (X25519 + XSalsa20-Poly1305).`;
if (!LIVE) {
  $("connect").textContent = "Launching soon"; $("connect").disabled = true;
  $("notice").hidden = false;
  $("foot").textContent = `Contract deployment to ${CFG.name} mainnet (chain ${CFG.chainId}) is in progress. Ciphertext = 24-byte nonce ‖ NaCl box (X25519 + XSalsa20-Poly1305).`;
  $("peer").disabled = true; $("text").placeholder = "Opens soon";
  $("pill").lastChild.textContent = "COMING TO ELYSIUM"; $("bar").hidden = true;
} else if (window.ethereum?.selectedAddress) connect();
