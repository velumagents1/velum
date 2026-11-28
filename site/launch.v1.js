import { ethers } from "/vendor/ethers-6.13.4.min.js";
import { REGISTRY, REGISTRY_ABI, FACTORY_ABI, HOLDERS, TIERS, WINDOWS, configIdFor, launchParams, launchTx, parseLaunched } from "/launch.core.v1.js";

const CFG = Object.assign({ chainId: 99901, chainHex: "0x1863d", name: "Elysium", rpc: "https://rpc.elysium.kinetiq.xyz", explorer: "https://elyscan.live", api: "" }, window.VELUM_CFG || {});
const $ = (id) => document.getElementById(id);
const short = (a) => a.slice(0, 8) + "…" + a.slice(-6);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const rpcs = CFG.readRpcs || ["https://rpc.montramarkets.xyz", CFG.rpc];
const reader = new ethers.FallbackProvider(rpcs.map((u, i) => ({ provider: new ethers.JsonRpcProvider(u, CFG.chainId, { staticNetwork: true, batchMaxCount: 1 }), priority: i + 1, weight: 1, stallTimeout: 3000 })), CFG.chainId, { quorum: 1 });
const S = { factory: null, fee: 0n, enabled: false, signer: null, me: null, busy: false, file: null, cfg: {} };

function toast(t) { const el = $("toast"); el.textContent = t; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 2600); }
function err(e) { const m = e?.shortMessage || e?.info?.error?.message || e?.message || String(e); toast(m.length > 140 ? m.slice(0, 140) + "…" : m); console.error(e); return m; }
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
    $("st-1").classList.add("done"); $("st-1-s").textContent = short(S.me);
    eth.on?.("accountsChanged", () => location.reload());
    sync();
  } catch (e) { err(e); }
}

const configId = () => configIdFor(+$("tier").value, +$("win").value);
async function loadConfig(id) {
  if (S.cfg[id] !== undefined) return S.cfg[id];
  const c = await new ethers.Contract(S.factory, FACTORY_ABI, reader).getConfig(id);
  return (S.cfg[id] = c.enabled && c.quote === ethers.ZeroAddress ? c : null);
}
function firstBuy() { const v = $("buy").value.trim(); if (!v) return 0n; try { const w = ethers.parseEther(v); return w > 0n ? w : 0n; } catch { return null; } }
function feeTo() {
  const r = $("route").value;
  if (r === "holders") return HOLDERS;
  if (r === "addr") { const a = $("addr").value.trim(); return ethers.isAddress(a) ? ethers.getAddress(a) : undefined; }
  return null;
}
function problem() {
  if (!S.factory) return "Loading Montra…";
  if (!S.enabled) return "Montra launches are paused";
  if (!S.signer) return "Connect wallet first";
  if (!$("name").value.trim()) return "Add a name";
  if (!/^[A-Za-z0-9]{1,10}$/.test($("symbol").value.trim())) return "Ticker: letters and digits, 10 max";
  if (!S.file) return "Add a logo";
  if (firstBuy() === null) return "First buy is not a number";
  if (feeTo() === undefined) return "Fee address is not valid";
  return "";
}
async function sync() {
  const t = TIERS[+$("tier").value], w = WINDOWS[+$("win").value], r = $("route").value;
  $("addrwrap").hidden = r !== "addr";
  $("pvname").textContent = $("name").value.trim() || "Your token";
  $("pvsym").textContent = "$" + ($("symbol").value.trim().toUpperCase() || "TICKER");
  $("pvdesc").textContent = $("desc").value.trim() || "Describe your token on the left.";
  $("pvfee").textContent = t + "%";
  $("pvroute").textContent = { me: "Your wallet", holders: "The holders", addr: "Another address" }[r];
  const buy = firstBuy() || 0n;
  $("pvpay").textContent = (S.fee + buy) > 0n ? `${ethers.formatEther(S.fee + buy)} HYPE + gas` : "gas only";
  $("feehint").textContent = `Every trade pays ${t}%: 0.4% to Montra, most of the rest to the creator side${w ? `. Buys pay up to 99% in the first ${w >= 60 ? w / 60 + " min" : w + " s"}, falling to ${t}%` : ""}.` + (r === "me" || r === "addr" ? " A single recipient can lower the fee later, never raise it." : " Paid to the holders, the fee is fixed for good.");
  $("cfgid").textContent = S.factory ? `CONFIG #${configId()}` : "";
  const p = problem();
  $("go").disabled = !!p || S.busy;
  $("go").innerHTML = S.busy ? "Launching…" : p || 'Launch on Montra <span class="arr">→</span>';
}

async function post(path, body, type) {
  const r = await fetch(CFG.api + path, { method: "POST", headers: { "content-type": type }, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.uri) throw new Error(j.error || `Upload failed (${r.status})`);
  return j.uri;
}

async function launch(ev) {
  ev.preventDefault();
  if (problem() || S.busy) return;
  S.busy = true; sync();
  $("log").innerHTML = ""; $("done").hidden = true;
  try {
    const id = configId();
    const cfg = await loadConfig(id);
    if (!cfg) throw new Error("That fee tier is not open right now. Pick another.");
    const name = $("name").value.trim(), symbol = $("symbol").value.trim().toUpperCase(), description = $("desc").value.trim();
    const website = $("web").value.trim(), twitter = $("tw").value.trim(), telegram = $("tg").value.trim();
    let li = log("Uploading logo…");
    const image = await post("/api/launch/image", S.file, S.file.type);
    li.textContent = "Logo uploaded"; li.className = "ok";
    li = log("Uploading metadata…");
    const meta = { name, symbol, description, image };
    if (website) meta.website = website; if (twitter) meta.twitter = twitter; if (telegram) meta.telegram = telegram;
    const metadataURI = await post("/api/launch/metadata", JSON.stringify(meta), "application/json");
    li.textContent = "Metadata uploaded"; li.className = "ok";

    const salt = ethers.hexlify(ethers.randomBytes(32));
    const params = launchParams(ethers, { name, symbol, metadataURI, logo: image, description, website, twitter, telegram, configId: id, salt, feeTo: feeTo(), firstBuy: firstBuy() || 0n });
    const tx = launchTx(ethers, S.factory, params, S.fee);
    const f = new ethers.Contract(S.factory, FACTORY_ABI, reader);
    const predicted = await f.predictTokenAddress(S.me, salt, id);
    li = log("Checking the launch…");
    const bal = await reader.getBalance(S.me);
    if (bal < tx.value) throw new Error(`Not enough HYPE: need ${ethers.formatEther(tx.value)} plus gas`);
    let gas;
    try { gas = await reader.estimateGas({ ...tx, from: S.me }); }
    catch (e) { throw new Error("Montra would reject this launch: " + (e?.shortMessage || e?.message || e)); }
    li.textContent = "Launch checks out"; li.className = "ok";
    li = log("Confirm in your wallet…");
    const sent = await S.signer.sendTransaction({ ...tx, gasLimit: (gas * 12n) / 10n });
    li.innerHTML = `Sent <a href="${CFG.explorer}/tx/${sent.hash}" target="_blank" rel="noopener">${short(sent.hash)}</a>, waiting for Elysium…`;
    let rc = null;
    for (let i = 0; i < 90 && !rc; i++) { rc = await reader.getTransactionReceipt(sent.hash).catch(() => null); if (!rc) await new Promise((r) => setTimeout(r, 2000)); }
    if (!rc) throw new Error("Still pending. Check the transaction on the explorer.");
    if (rc.status !== 1) throw new Error("The launch reverted on chain");
    li.className = "ok";
    const got = parseLaunched(ethers, rc.logs, S.factory);
    const token = (got?.token || predicted).toLowerCase();
    log("Launched on Montra", "ok");
    $("st-3").classList.add("done");
    const url = `https://montramarkets.xyz/token/${token}`;
    $("done").innerHTML = `<b>$${esc(symbol)} is live</b><code>${esc(ethers.getAddress(token))}</code>${got && got.firstBuyOut > 0n ? `<span class="mono">First buy: ${Number(ethers.formatEther(got.firstBuyOut)).toLocaleString("en-US", { maximumFractionDigits: 0 })} ${esc(symbol)}</span>` : ""}<div class="job-a"><a class="btn btn-light" href="${url}" target="_blank" rel="noopener">Open on Montra <span class="arr">↗</span></a><button class="btn btn-dark" type="button" id="copyca">Copy CA</button><a class="btn btn-dark" href="${CFG.explorer}/tx/${sent.hash}" target="_blank" rel="noopener">Transaction</a></div>`;
    $("done").hidden = false;
    $("copyca").onclick = async () => { await navigator.clipboard.writeText(ethers.getAddress(token)).catch(() => {}); toast("CA copied"); };
  } catch (e) {
    const m = err(e);
    log(esc(m.length > 200 ? m.slice(0, 200) + "…" : m), "bad");
  } finally { S.busy = false; sync(); }
}

async function init() {
  try {
    S.factory = await new ethers.Contract(REGISTRY, REGISTRY_ABI, reader).get(ethers.encodeBytes32String("factory"));
    const f = new ethers.Contract(S.factory, FACTORY_ABI, reader);
    [S.enabled, S.fee] = await Promise.all([f.launchEnabled(), f.launchFee()]);
    $("foot").innerHTML = `Montra LaunchFactory <a href="${CFG.explorer}/address/${S.factory}" target="_blank" rel="noopener">${short(S.factory)}</a> · launch fee ${S.fee ? ethers.formatEther(S.fee) + " HYPE" : "none"}`;
    if (!S.enabled) $("pill").lastChild.textContent = "LAUNCHES PAUSED";
  } catch (e) { $("foot").textContent = "Could not reach Elysium. Refresh in a moment."; console.error(e); }
  sync();
}

$("connect").onclick = connect;
$("form").onsubmit = launch;
$("form").oninput = sync;
$("form").onchange = sync;
$("logo").onchange = () => {
  const f = $("logo").files[0];
  S.file = null; $("logoprev").hidden = true; $("pvimg").style.backgroundImage = ""; $("pvimg").textContent = "?";
  if (f) {
    if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(f.type)) toast("PNG, JPEG, WebP or GIF only");
    else if (f.size > 2 * 1024 * 1024) toast("Logo must be under 2 MB");
    else { S.file = f; const u = URL.createObjectURL(f); $("logoprev").src = u; $("logoprev").hidden = false; $("pvimg").style.backgroundImage = `url("${u}")`; $("pvimg").textContent = ""; }
  }
  sync();
};
$("burger").onclick = () => { $("burger").classList.toggle("open"); $("links").classList.toggle("open"); };
init();
