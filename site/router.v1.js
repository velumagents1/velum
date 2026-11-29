import { CFG, $, esc, short, usd, W, toast, err, connect as walletConnect, usdcBalance, payFetch } from "/x402.v1.js";

const API = "/api/router/v1";
const KEY = "velum.router.key";
const S = { key: localStorage.getItem(KEY) || "", busy: false };

async function connect() {
  if (!(await walletConnect())) return false;
  const bal = await usdcBalance(W.me);
  $("me").textContent = `${short(W.me)} · ${bal == null ? "–" : usd(bal)} USDC`;
  return true;
}

function setKey(k) {
  S.key = k.trim();
  if (S.key) localStorage.setItem(KEY, S.key); else localStorage.removeItem(KEY);
  $("k-in").value = S.key;
  stats();
}

async function stats() {
  const el = $("stats");
  if (!/^vr_[0-9a-f]{48}$/i.test(S.key)) { el.innerHTML = `<p class="dim">Paste or create a key to see your usage.</p>`; return; }
  try {
    const r = await fetch(API + "/me", { headers: { authorization: "Bearer " + S.key } });
    const d = await r.json();
    if (!r.ok) { el.innerHTML = `<p>${esc(d.error?.message || "Key not valid")}</p>`; return; }
    el.innerHTML = `<p>WALLET <b>${short(d.address)}</b></p><p>COMPUTE TODAY <b>${usd(d.computeLeft)}</b> / ${usd(d.computeDaily)} USDC</p><p>CREDIT <b>${usd(d.balance)}</b> USDC</p><p>AVAILABLE <b>${usd(d.available)}</b> USDC</p>`;
  } catch (e) { el.innerHTML = `<p class="dim">Could not load usage.</p>`; }
}

async function newKey() {
  if (S.busy) return;
  if (!W.me && !(await connect())) return;
  S.busy = true;
  try {
    const issued = new Date().toISOString();
    const signature = await W.signer.signMessage(`Velum Router key\n\nAddress: ${W.me}\nIssued: ${issued}`);
    const r = await fetch(API + "/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: W.me, issued, signature }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "Could not create a key");
    $("k-val").textContent = d.key;
    $("k-show").hidden = false;
    setKey(d.key);
    toast("Key created");
  } catch (e) { err(e); }
  finally { S.busy = false; }
}

async function topUp(amount) {
  if (S.busy) return;
  if (!W.me && !(await connect())) return;
  S.busy = true;
  try {
    const { res, paid } = await payFetch(`/api/router/topup?amount=${amount}`, { method: "POST" });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || "Top-up failed");
    toast(`Added ${amount} USDC credit`);
    if (paid?.transaction) $("me").innerHTML = `${short(W.me)} · topped up · <a href="${CFG.explorer}/tx/${paid.transaction}" target="_blank" rel="noopener">${short(paid.transaction)}</a>`;
    stats();
  } catch (e) { err(e); }
  finally { S.busy = false; }
}

async function models() {
  try {
    const d = await (await fetch(API + "/models")).json();
    $("models").innerHTML = d.data.map((m) => `<article class="job"><div class="job-h rt-m"><b>${esc(m.name)}</b><span class="amt cl-price">${m.price_per_mtok_usdc ? `${m.price_per_mtok_usdc.prompt} / ${m.price_per_mtok_usdc.completion}` : "–"}</span><code>${esc(m.id)}</code><span class="dim mono">${m.context_length ? Math.round(m.context_length / 1000) + "K CTX" : ""}</span></div></article>`).join("");
  } catch { $("models").innerHTML = `<p class="mm-empty mono">Could not load models.</p>`; }
}

$("connect").onclick = () => (W.me ? null : connect());
$("k-new").onclick = newKey;
$("k-copy").onclick = () => navigator.clipboard.writeText($("k-val").textContent).then(() => toast("Copied"));
$("k-in").onchange = (e) => setKey(e.target.value);
document.querySelector(".rt-top").onclick = (e) => { const b = e.target.closest("[data-top]"); if (b) topUp(b.dataset.top); };
$("burger")?.addEventListener("click", () => $("links").classList.toggle("open"));
$("k-in").value = S.key;
stats();
models();
