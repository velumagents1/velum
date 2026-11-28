import { ethers } from "/vendor/ethers-6.13.4.min.js";

const CFG = Object.assign({
  chainId: 99901,
  chainHex: "0x1863d",
  name: "Elysium",
  rpc: "https://rpc.elysium.kinetiq.xyz",
  explorer: "https://elyscan.live",
  keys: "0x3Ce4152e172c6ed3AdFc049151CAf195D626C392",
  acp: "0x9165e6a71c1A58f31Cc50E1D7575b25e2920CEC5",
  hook: "0xf7a9FC51Ed0Bc0e53eA3671A9dAA035058aAbB55",
}, window.VELUM_CFG || {});
const ACP_ABI = [
  "function createJob(address provider,address evaluator,uint256 expiredAt,string description,address hook) returns (uint256)",
  "function setBudget(uint256 jobId,uint256 amount,bytes optParams)",
  "function fund(uint256 jobId,uint256 expectedBudget,bytes optParams) payable",
  "function submit(uint256 jobId,bytes32 deliverable,bytes optParams)",
  "function complete(uint256 jobId,bytes32 reason,bytes optParams)",
  "function reject(uint256 jobId,bytes32 reason,bytes optParams)",
  "function claimRefund(uint256 jobId)",
  "function jobCount() view returns (uint256)",
  "function jobsOf(address) view returns (uint256[])",
  "function getJob(uint256) view returns (tuple(address client,address provider,address evaluator,address hook,uint64 createdAt,uint64 expiredAt,uint8 status,uint256 budget,bytes32 deliverable,bytes32 reason,string description))",
  "event JobCreated(uint256 indexed jobId,address indexed client,address indexed provider,address evaluator,uint256 expiredAt)",
];
const HOOK_ABI = ["function sealedOf(uint256) view returns (bytes)"];
const KEY_ABI = ["function keyOf(address) view returns (bytes32)", "function registerKey(bytes32 key)"];
const KEY_MSG = "Velum Veilnet encryption key v1\n\nSigning derives your private messaging key. It costs no gas and never leaves this browser.";
const STATUS = ["Open", "Funded", "Submitted", "Completed", "Rejected", "Expired"];
const nacl = window.nacl;
const $ = (id) => document.getElementById(id);
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const same = (a, b) => a && b && a.toLowerCase() === b.toLowerCase();

const rpcs = [CFG.rpc, "https://rpc.elysp.com", "https://rpc-live.elysp.com"].filter((u, i, a) => a.indexOf(u) === i);
const reader = rpcs.length > 1
  ? new ethers.FallbackProvider(rpcs.map((u, i) => ({ provider: new ethers.JsonRpcProvider(u, CFG.chainId, { staticNetwork: true, batchMaxCount: 1 }), priority: i + 1, weight: 1, stallTimeout: 2500 })), CFG.chainId, { quorum: 1 })
  : new ethers.JsonRpcProvider(CFG.rpc, CFG.chainId, { staticNetwork: true });
const acpR = new ethers.Contract(CFG.acp, ACP_ABI, reader);
const hookR = new ethers.Contract(CFG.hook, HOOK_ABI, reader);
const keysR = new ethers.Contract(CFG.keys, KEY_ABI, reader);
const LIVE = CFG.acp !== ethers.ZeroAddress && CFG.hook !== ethers.ZeroAddress;
const S = { me: null, signer: null, kp: null, jobs: new Map(), extra: new Set(), open: new Map(), raw: new Set(), drafts: new Map(), busy: false, timer: null };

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
    S.signer = await new ethers.BrowserProvider(eth, "any").getSigner(acc);
    S.me = ethers.getAddress(acc);
    $("connect").textContent = short(S.me);
    $("st-connect").classList.add("done"); $("st-connect-s").textContent = short(S.me);
    $("unlock").disabled = false; $("createbtn").disabled = false;
    const bal = await reader.getBalance(S.me);
    $("me").textContent = `${short(S.me)} · ${Number(ethers.formatEther(bal)).toFixed(4)} HYPE`;
    const cached = sessionStorage.getItem("veilnet:" + S.me);
    if (cached) await unlockWith(cached);
    eth.on?.("accountsChanged", () => location.reload());
    eth.on?.("chainChanged", () => location.reload());
    await refresh();
    clearInterval(S.timer); S.timer = setInterval(refresh, 8000);
  } catch (e) { err(e); }
}

async function unlockWith(sig) {
  S.kp = nacl.box.keyPair.fromSecretKey(ethers.getBytes(ethers.keccak256(sig)));
  sessionStorage.setItem("veilnet:" + S.me, sig);
  $("st-unlock").classList.add("done"); $("st-unlock-s").textContent = "Key ready in this tab";
  $("unlock").disabled = true;
  await checkRegistered();
  render();
}
async function unlock() { try { await unlockWith(await S.signer.signMessage(KEY_MSG)); } catch (e) { err(e); } }
const myPub = () => ethers.hexlify(S.kp.publicKey);

async function checkRegistered() {
  const k = await keysR.keyOf(S.me);
  const ok = same(k, myPub());
  $("register").disabled = ok;
  $("register").textContent = k === ethers.ZeroHash ? "Publish key" : ok ? "Key published" : "Update key";
  $("st-register").classList.toggle("done", ok);
  $("st-register-s").textContent = ok ? "Providers can seal work to you" : "So providers can seal work to you";
}
async function register() {
  try {
    const tx = await send("Publishing key", () => new ethers.Contract(CFG.keys, KEY_ABI, S.signer).registerKey(myPub()));
    if (tx) await checkRegistered();
  } catch (e) { err(e); }
}

async function send(label, fn) {
  if (S.busy) return null;
  S.busy = true; render();
  try {
    toast("Confirm in your wallet…");
    const tx = await fn();
    toast(label + "…");
    const r = await tx.wait();
    toast(label.replace(/ing$/, "ed").replace(/Sealed$/, "Submitted"));
    return r;
  } catch (e) { err(e); return null; }
  finally { S.busy = false; await refresh(); }
}

function seal(text, clientPub, evalPub) {
  const K = nacl.randomBytes(32), n0 = nacl.randomBytes(24);
  const body = nacl.secretbox(new TextEncoder().encode(text), n0, K);
  const eph = nacl.box.keyPair();
  const slot = (pub) => { const n = nacl.randomBytes(24); return ethers.concat([n, nacl.box(K, n, ethers.getBytes(pub), eph.secretKey)]); };
  return ethers.concat([new Uint8Array([1]), eph.publicKey, slot(clientPub), slot(evalPub), n0, body]);
}
function unseal(env) {
  const b = ethers.getBytes(env);
  if (b.length < 217 || b[0] !== 1) return null;
  const eph = b.slice(1, 33);
  for (const off of [33, 105]) {
    const K = nacl.box.open(b.slice(off + 24, off + 72), b.slice(off, off + 24), eph, S.kp.secretKey);
    if (K) { const out = nacl.secretbox.open(b.slice(201), b.slice(177, 201), K); if (out) return new TextDecoder().decode(out); }
  }
  return null;
}

async function loadJob(id) {
  const j = await acpR.getJob(id);
  const job = { id, client: j.client, provider: j.provider, evaluator: j.evaluator, hook: j.hook, createdAt: Number(j.createdAt), expiredAt: Number(j.expiredAt), status: Number(j.status), budget: j.budget, deliverable: j.deliverable, description: j.description };
  const prev = S.jobs.get(id);
  if (job.status >= 2 && same(job.hook, CFG.hook)) job.env = prev?.env ?? (await hookR.sealedOf(id));
  S.jobs.set(id, job);
}

async function refresh() {
  if (!LIVE) return;
  try {
    const ids = new Set(S.extra);
    if (S.me) for (const i of await acpR.jobsOf(S.me)) ids.add(Number(i));
    await Promise.all([...ids].map(loadJob));
    render();
  } catch (e) { console.error(e); }
}

function roles(j) {
  const r = [];
  if (same(j.client, S.me)) r.push("client");
  if (same(j.provider, S.me)) r.push("provider");
  if (same(j.evaluator, S.me)) r.push("evaluator");
  return r;
}

function card(j) {
  const r = roles(j), st = STATUS[j.status], now = Date.now() / 1000;
  const expired = now >= j.expiredAt, busy = S.busy ? " disabled" : "";
  const link = (a) => a === ethers.ZeroAddress ? "—" : `<a href="${CFG.explorer}/address/${a}" target="_blank" rel="noopener">${same(a, S.me) ? "you" : short(a)}</a>`;
  let acts = "", body = "";
  if (j.status === 0) {
    if (r.includes("client") || r.includes("provider")) acts += `<input data-k="budget" placeholder="Budget HYPE" inputmode="decimal" value="${j.budget > 0n ? ethers.formatEther(j.budget) : ""}"><button class="btn btn-dark" data-a="budget"${busy}>Set budget</button>`;
    if (r.includes("client") && j.budget > 0n) acts += `<button class="btn btn-light" data-a="fund"${busy}>Fund ${ethers.formatEther(j.budget)} HYPE</button>`;
    if (r.includes("client")) acts += `<button class="btn btn-dark" data-a="reject"${busy}>Cancel</button>`;
  }
  if (j.status === 1 && r.includes("provider")) {
    acts += `<textarea data-k="work" rows="3" placeholder="Deliverable. Sealed to the client and evaluator before it leaves this tab."${S.kp ? "" : " disabled"}>${esc(S.drafts.get(j.id) || "")}</textarea><button class="btn btn-light" data-a="submit"${S.kp ? busy : " disabled"}>Seal &amp; submit</button>`;
    if (!S.kp) acts += `<span class="job-n">Unlock your key to seal work.</span>`;
  }
  if ((j.status === 1 || j.status === 2) && r.includes("evaluator")) {
    if (j.status === 2) acts += `<button class="btn btn-light" data-a="complete"${busy}>Approve &amp; pay</button>`;
    acts += `<button class="btn btn-dark" data-a="reject"${busy}>Reject &amp; refund</button>`;
  }
  if ((j.status === 1 || j.status === 2) && expired) acts += `<button class="btn btn-dark" data-a="refund"${busy}>Claim refund</button>`;
  if (j.env && j.env !== "0x") {
    const can = r.includes("client") || r.includes("evaluator");
    if (S.raw.has(j.id)) body = `<div class="job-x raw">${j.env}</div>`;
    else if (S.open.has(j.id)) { const t = S.open.get(j.id); body = `<div class="job-x ${t == null ? "" : "ok"}">${t == null ? "Cannot decrypt with this key." : esc(t)}</div>`; }
    acts += can ? `<button class="btn btn-dark" data-a="open"${S.kp ? "" : " disabled"}>${S.open.has(j.id) ? "Hide" : "Open deliverable"}</button>` : `<span class="job-n">Deliverable sealed. Only client and evaluator can open it.</span>`;
    acts += `<button class="btn btn-dark" data-a="raw">${S.raw.has(j.id) ? "Hide" : "Onchain view"}</button>`;
    if (can && !S.kp) acts += `<span class="job-n">Unlock your key to open it.</span>`;
  }
  const left = j.expiredAt - now;
  const exp = j.status >= 3 ? new Date(j.expiredAt * 1000).toLocaleDateString() : left <= 0 ? "expired" : left < 3600 ? Math.ceil(left / 60) + " min left" : left < 172800 ? Math.round(left / 3600) + " h left" : Math.round(left / 86400) + " days left";
  return `<div class="job" data-id="${j.id}">
    <div class="job-h"><b>Job #${j.id}</b><span class="tag s ${st}">${st.toUpperCase()}</span>${r.map((x) => `<span class="tag">${x}</span>`).join("")}<span class="amt">${j.budget > 0n ? ethers.formatEther(j.budget) + " HYPE" : "no budget"}</span></div>
    <p class="job-d">${esc(j.description || "(no brief)")}</p>
    <div class="job-m"><span><i>CLIENT</i>${link(j.client)}</span><span><i>PROVIDER</i>${link(j.provider)}</span><span><i>EVALUATOR</i>${link(j.evaluator)}</span></div>
    <div class="job-n">${same(j.hook, CFG.hook) ? "Sealed Jobs hook" : j.hook === ethers.ZeroAddress ? "No hook: deliverable not sealed" : "Hook " + short(j.hook)} · ${exp}</div>
    ${body}${acts ? `<div class="job-a">${acts}</div>` : ""}
  </div>`;
}

function render() {
  const el = $("jobs");
  if (!LIVE) return;
  if (!S.jobs.size) { el.innerHTML = `<p class="mm-empty mono">${S.me ? "No jobs yet. Create one, or open a job by number." : "Connect a wallet to see jobs where you are client, provider or evaluator."}</p>`; return; }
  const focus = document.activeElement?.closest?.(".job")?.dataset.id;
  if (focus != null && document.activeElement.matches("input,textarea")) return;
  el.innerHTML = [...S.jobs.values()].sort((a, b) => b.id - a.id).map(card).join("");
}

async function act(id, a, jobEl) {
  const j = S.jobs.get(id);
  const c = () => new ethers.Contract(CFG.acp, ACP_ABI, S.signer);
  if (a === "raw") { S.raw.has(id) ? S.raw.delete(id) : S.raw.add(id); S.open.delete(id); return render(); }
  if (a === "open") { if (S.open.has(id)) S.open.delete(id); else S.open.set(id, unseal(j.env)); S.raw.delete(id); return render(); }
  if (!S.signer) return toast("Connect a wallet first");
  if (a === "budget") {
    const v = jobEl.querySelector('[data-k="budget"]').value.trim();
    let wei; try { wei = ethers.parseEther(v); } catch { return toast("Enter a budget in HYPE"); }
    if (wei <= 0n) return toast("Budget must be above zero");
    return send("Setting budget", () => c().setBudget(id, wei, "0x"));
  }
  if (a === "fund") {
    if (j.provider === ethers.ZeroAddress) return toast("Set a provider first");
    if (same(j.hook, CFG.hook)) {
      const [kc, ke] = await Promise.all([keysR.keyOf(j.client), keysR.keyOf(j.evaluator)]);
      if (kc === ethers.ZeroHash) return toast("Publish your key first");
      if (ke === ethers.ZeroHash) return toast("Evaluator has not published a key yet");
    }
    return send("Funding job", () => c().fund(id, j.budget, "0x", { value: j.budget }));
  }
  if (a === "submit") {
    const text = jobEl.querySelector('[data-k="work"]').value.trim();
    if (!text) return toast("Write the deliverable first");
    const [kc, ke] = await Promise.all([keysR.keyOf(j.client), keysR.keyOf(j.evaluator)]);
    if (kc === ethers.ZeroHash || ke === ethers.ZeroHash) return toast("Client or evaluator has no published key");
    const env = seal(text, kc, ke);
    const r = await send("Sealing", () => c().submit(id, ethers.keccak256(env), env));
    if (r) S.drafts.delete(id);
    return;
  }
  if (a === "complete") return send("Releasing payment", () => c().complete(id, ethers.ZeroHash, "0x"));
  if (a === "reject") return send("Rejecting", () => c().reject(id, ethers.ZeroHash, "0x"));
  if (a === "refund") return send("Refunding", () => c().claimRefund(id));
}

$("jobs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-a]"); if (!b) return;
  const jobEl = b.closest(".job");
  act(Number(jobEl.dataset.id), b.dataset.a, jobEl).catch(err);
});
$("jobs").addEventListener("input", (e) => {
  if (e.target.dataset.k === "work") S.drafts.set(Number(e.target.closest(".job").dataset.id), e.target.value);
});
$("jobs").addEventListener("focusout", () => setTimeout(render, 0));

$("newjob").onsubmit = async (e) => {
  e.preventDefault();
  if (!S.signer) return toast("Connect a wallet first");
  const p = $("f-provider").value.trim(), ev = $("f-evaluator").value.trim() || S.me;
  if (!ethers.isAddress(p)) return toast("Enter the provider's 0x address");
  if (!ethers.isAddress(ev)) return toast("Enter a valid evaluator address");
  const desc = $("f-desc").value.trim();
  if (!desc) return toast("Write a short brief");
  let wei = 0n;
  const bv = $("f-budget").value.trim();
  if (bv) { try { wei = ethers.parseEther(bv); } catch { return toast("Enter a budget in HYPE"); } }
  const exp = BigInt(Math.floor(Date.now() / 1000) + Number($("f-exp").value));
  const c = new ethers.Contract(CFG.acp, ACP_ABI, S.signer);
  const r = await send("Creating job", () => c.createJob(ethers.getAddress(p), ethers.getAddress(ev), exp, desc, CFG.hook));
  if (!r) return;
  const log = r.logs.map((l) => { try { return acpR.interface.parseLog(l); } catch { return null; } }).find((l) => l?.name === "JobCreated");
  const id = log ? Number(log.args.jobId) : null;
  $("newjob").reset();
  if (id != null && wei > 0n) await send("Setting budget", () => c.setBudget(id, wei, "0x"));
};

$("lookup").onsubmit = async (e) => {
  e.preventDefault();
  const n = Number($("lk").value);
  if (!Number.isInteger(n) || n < 0) return toast("Enter a job number");
  try {
    if (n >= Number(await acpR.jobCount())) return toast("Job #" + n + " does not exist");
    S.extra.add(n); $("lk").value = ""; await loadJob(n); render();
  } catch (e2) { err(e2); }
};

$("connect").onclick = () => (S.me || !LIVE ? null : connect());
$("unlock").onclick = unlock;
$("register").onclick = register;
$("burger").onclick = () => { $("burger").classList.toggle("open"); $("links").classList.toggle("open"); };
$("foot").innerHTML = `<a href="${CFG.explorer}/address/${CFG.acp}" target="_blank" rel="noopener">ERC-8183 contract</a> · <a href="${CFG.explorer}/address/${CFG.hook}" target="_blank" rel="noopener">Sealed Jobs hook</a> on ${CFG.name} (chain ${CFG.chainId}). Envelope = X25519 key wrap to client + evaluator, XSalsa20-Poly1305 body. Budgets escrowed in HYPE.`;
if (!LIVE) {
  $("connect").textContent = "Launching soon"; $("connect").disabled = true;
  $("notice").hidden = false; $("bar").hidden = true;
  $("pill").lastChild.textContent = "COMING TO ELYSIUM";
  $("foot").textContent = `Contract deployment to ${CFG.name} mainnet (chain ${CFG.chainId}) is in progress.`;
  $("jobs").innerHTML = '<p class="mm-empty mono">Jobs open here once the contracts are live.</p>';
  document.querySelectorAll("#newjob input,#newjob textarea,#newjob select,#lookup input").forEach((x) => (x.disabled = true));
} else if (window.ethereum?.selectedAddress) connect();
