import { ethers, CFG, $, esc, short, usd, W, toast, err, connect as walletConnect, usdcBalance, payFetch } from "/x402.v1.js";

const S = { list: [], sel: null, busy: false };

async function connect() {
  if (!(await walletConnect())) return false;
  $("l-go").disabled = false;
  const bal = await usdcBalance(W.me);
  $("me").textContent = `${short(W.me)} · ${bal == null ? "–" : usd(bal)} USDC`;
  render();
  return true;
}

async function tryIt() {
  const s = S.sel;
  if (!s || S.busy) return;
  if (!W.me && !(await connect())) return;
  S.busy = true; render();
  const out = $("t-out");
  try {
    const init = { method: s.method, headers: { "content-type": "application/json" } };
    if (s.method === "POST") { JSON.parse($("t-body").value || "{}"); init.body = $("t-body").value || "{}"; }
    const { res: r, req, paid } = await payFetch(s.url, init);
    const body = await r.text();
    let pretty = body;
    try { const j = JSON.parse(body); pretty = j.answer ?? JSON.stringify(j, null, 2); } catch {}
    out.hidden = false;
    out.innerHTML = (paid?.transaction ? `Paid ${usd(req.maxAmountRequired)} USDC · <a href="${CFG.explorer}/tx/${paid.transaction}" target="_blank" rel="noopener">${short(paid.transaction)}</a>\n\n` : `HTTP ${r.status}\n\n`) + esc(pretty);
    if (req) toast(paid?.success ? "Paid & answered" : "Payment not settled");
  } catch (e) { err(e); }
  finally { S.busy = false; render(); }
}

function pick(id) {
  S.sel = S.list.find((s) => s.id === id) || null;
  if (!S.sel) return render();
  $("t-sel").textContent = `${S.sel.name} · ${usd(S.sel.price)} USDC`;
  $("t-body-l").hidden = S.sel.method !== "POST";
  $("t-body").value = S.sel.method === "POST" ? (S.sel.body ? JSON.stringify(JSON.parse(S.sel.body), null, 1) : "{}") : "";
  $("t-out").hidden = true;
  render();
  $("try").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function render() {
  const el = $("services");
  $("count").textContent = S.list.length ? `${S.list.filter((s) => s.status === "live").length} LIVE` : "";
  el.innerHTML = S.list.length ? S.list.map((s) => `<article class="job${S.sel?.id === s.id ? " sel" : ""}">
    <div class="job-h"><b>${esc(s.name)}</b><span class="tag s ${esc(s.status)}">${esc(String(s.status).toUpperCase())}</span><span class="tag">${esc(s.method)}</span><span class="amt cl-price">${usd(s.price || 0)} USDC</span></div>
    <p class="job-d">${esc(s.description || "")}</p>
    <div class="job-m"><span><i>ENDPOINT</i><b>${esc(s.url.replace(/^https:\/\//, ""))}</b></span><span><i>PAYEE</i>${s.payTo ? `<a href="${CFG.explorer}/address/${esc(s.payTo)}" target="_blank" rel="noopener">${short(s.payTo)}</a>` : "–"}</span><span><i>BY</i>${s.builtin ? "Velum" : short(s.owner)}</span></div>
    ${s.reason && s.status !== "live" ? `<p class="job-n">${esc(s.reason)}</p>` : ""}
    <div class="job-a"><button class="btn ${S.sel?.id === s.id ? "btn-light" : "btn-dark"}" data-pick="${esc(s.id)}" ${s.status !== "live" ? "disabled" : ""}>Try</button></div>
  </article>`).join("") : `<p class="mm-empty mono">No APIs listed yet.</p>`;
  $("t-go").disabled = !S.sel || S.busy;
  $("t-go").innerHTML = S.busy ? "Working…" : S.sel ? `Pay ${usd(S.sel.price)} USDC &amp; call <span class="arr">→</span>` : `Pay &amp; call <span class="arr">→</span>`;
}

async function load() {
  try { S.list = (await (await fetch("/api/call/services")).json()).services || []; }
  catch { S.list = []; }
  render();
}

async function listApi(e) {
  e.preventDefault();
  if (!W.me && !(await connect())) return;
  const s = { name: $("l-name").value.trim(), url: $("l-url").value.trim(), method: $("l-method").value, description: $("l-desc").value.trim() };
  if (!s.name || !/^https:\/\//.test(s.url)) return toast("Name and an https endpoint are required");
  try {
    const issued = new Date().toISOString();
    const signature = await W.signer.signMessage(`Velum Call listing\n\nName: ${s.name}\nURL: ${s.url}\nMethod: ${s.method}\nDescription: ${s.description}\nIssued: ${issued}`);
    toast("Checking your endpoint…");
    const r = await fetch("/api/call/services", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...s, issued, signature }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "Listing failed");
    toast("Listed");
    $("list").reset();
    await load();
  } catch (e) { err(e); }
}

$("connect").onclick = () => (W.me ? null : connect());
$("t-go").onclick = tryIt;
$("list").onsubmit = listApi;
$("services").onclick = (e) => { const b = e.target.closest("[data-pick]"); if (b) pick(b.dataset.pick); };
$("burger")?.addEventListener("click", () => $("links").classList.toggle("open"));
load();
