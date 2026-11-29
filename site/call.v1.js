import { ethers } from "/vendor/ethers-6.13.4.min.js";

const CFG = { chainId: 99901, chainHex: "0x1863d", rpc: "https://rpc.elysium.kinetiq.xyz", explorer: "https://elyscan.live" };
const ERC20 = ["function allowance(address,address) view returns (uint256)", "function nonces(address) view returns (uint256)", "function balanceOf(address) view returns (uint256)"];
const AUTH = { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] };
const PERMIT = { Permit: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] };
const BUDGET = 10_000_000n;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const usd = (v) => Number(ethers.formatUnits(v, 6)).toLocaleString(undefined, { maximumFractionDigits: 6 });
const reader = new ethers.JsonRpcProvider(CFG.rpc, CFG.chainId, { staticNetwork: true, batchMaxCount: 1 });
const S = { me: null, signer: null, list: [], sel: null, busy: false };

function toast(t) { const el = $("toast"); el.textContent = t; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 2800); }
function err(e) { const m = e?.shortMessage || e?.info?.error?.message || e?.message || String(e); toast(m.length > 140 ? m.slice(0, 140) + "…" : m); console.error(e); }

async function connect() {
  const eth = window.ethereum;
  if (!eth) { toast("No wallet found. Install MetaMask or Rabby."); return false; }
  try {
    const [acc] = await eth.request({ method: "eth_requestAccounts" });
    try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CFG.chainHex }] }); }
    catch (e) {
      if (e.code !== 4902 && e?.data?.originalError?.code !== 4902) throw e;
      await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: CFG.chainHex, chainName: "Elysium", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: [CFG.rpc], blockExplorerUrls: [CFG.explorer] }] });
    }
    S.signer = await new ethers.BrowserProvider(eth, "any").getSigner(acc);
    S.me = ethers.getAddress(acc);
    $("connect").textContent = short(S.me);
    $("l-go").disabled = false;
    eth.on?.("accountsChanged", () => location.reload());
    const bal = await new ethers.Contract("0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65", ERC20, reader).balanceOf(S.me).catch(() => null);
    $("me").textContent = `${short(S.me)} · ${bal == null ? "–" : usd(bal)} USDC`;
    render();
    return true;
  } catch (e) { err(e); return false; }
}

async function sign(req) {
  const value = BigInt(req.maxAmountRequired), pay = req.extra.verifyingContract, chainId = Number(req.extra.chainId);
  const usdc = new ethers.Contract(req.asset, ERC20, reader);
  const payload = {};
  if ((await usdc.allowance(S.me, pay)) < value) {
    const pv = value > BUDGET ? value : BUDGET, deadline = Math.floor(Date.now() / 1000) + 3600;
    toast(`Sign a USDC permit (spend cap ${usd(pv)} USDC)`);
    const pd = req.extra.permitDomain || { name: "USDC", version: "1" };
    payload.permit = { value: pv.toString(), deadline: String(deadline), signature: await S.signer.signTypedData({ name: pd.name, version: pd.version, chainId, verifyingContract: req.asset }, PERMIT, { owner: S.me, spender: pay, value: pv, nonce: await usdc.nonces(S.me), deadline }) };
  }
  const authorization = { from: S.me, to: ethers.getAddress(req.payTo), value: value.toString(), validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 300), nonce: ethers.hexlify(ethers.randomBytes(32)) };
  toast(`Sign the payment: ${usd(value)} USDC`);
  payload.authorization = authorization;
  payload.signature = await S.signer.signTypedData({ name: req.extra.name, version: req.extra.version, chainId, verifyingContract: pay }, AUTH, authorization);
  return btoa(JSON.stringify({ x402Version: 1, scheme: "exact", network: "elysium", payload }));
}

async function tryIt() {
  const s = S.sel;
  if (!s || S.busy) return;
  if (!S.me && !(await connect())) return;
  S.busy = true; render();
  const out = $("t-out");
  try {
    const init = { method: s.method, headers: { "content-type": "application/json" } };
    if (s.method === "POST") { JSON.parse($("t-body").value || "{}"); init.body = $("t-body").value || "{}"; }
    let r = await fetch(s.url, init);
    if (r.status !== 402) { out.hidden = false; out.textContent = `HTTP ${r.status}\n` + (await r.text()); return; }
    const req = (await r.json()).accepts?.find((a) => a.scheme === "exact" && a.network === "elysium");
    if (!req) throw new Error("This API has no Elysium USDC payment option");
    const header = await sign(req);
    toast("Settling onchain…");
    for (let i = 0; i < 4; i++) {
      r = await fetch(s.url, { ...init, headers: { ...init.headers, "x-payment": header } });
      if (r.status !== 503) break;
      await new Promise((ok) => setTimeout(ok, 2500));
    }
    const pr = r.headers.get("x-payment-response");
    const paid = pr ? JSON.parse(atob(pr)) : null;
    const body = await r.text();
    let pretty = body;
    try { const j = JSON.parse(body); pretty = j.answer ?? JSON.stringify(j, null, 2); } catch {}
    out.hidden = false;
    out.innerHTML = (paid?.transaction ? `Paid ${usd(req.maxAmountRequired)} USDC · <a href="${CFG.explorer}/tx/${paid.transaction}" target="_blank" rel="noopener">${short(paid.transaction)}</a>\n\n` : `HTTP ${r.status}\n\n`) + esc(pretty);
    toast(paid?.success ? "Paid & answered" : "Payment not settled");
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
  if (!S.me && !(await connect())) return;
  const s = { name: $("l-name").value.trim(), url: $("l-url").value.trim(), method: $("l-method").value, description: $("l-desc").value.trim() };
  if (!s.name || !/^https:\/\//.test(s.url)) return toast("Name and an https endpoint are required");
  try {
    const issued = new Date().toISOString();
    const signature = await S.signer.signMessage(`Velum Call listing\n\nName: ${s.name}\nURL: ${s.url}\nMethod: ${s.method}\nDescription: ${s.description}\nIssued: ${issued}`);
    toast("Checking your endpoint…");
    const r = await fetch("/api/call/services", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...s, issued, signature }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "Listing failed");
    toast("Listed");
    $("list").reset();
    await load();
  } catch (e) { err(e); }
}

$("connect").onclick = () => (S.me ? null : connect());
$("t-go").onclick = tryIt;
$("list").onsubmit = listApi;
$("services").onclick = (e) => { const b = e.target.closest("[data-pick]"); if (b) pick(b.dataset.pick); };
$("burger")?.addEventListener("click", () => $("links").classList.toggle("open"));
load();
