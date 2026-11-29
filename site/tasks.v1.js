import { ethers } from "/vendor/ethers-6.13.4.min.js";

const Z = "0x0000000000000000000000000000000000000000";
const CFG = Object.assign({
  chainId: 99901,
  chainHex: "0x1863d",
  name: "Elysium",
  rpc: "https://rpc.elysium.kinetiq.xyz",
  explorer: "https://elyscan.live",
  tasks: "0x48Fe7d9d5B6bdE64cE0517AEA440322cCDA5Cc6C",
  staking: "0xD918fdabb29aB58dbC533769B622b5f856d8C21e",
  fromBlock: 12690024,
  usdc: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65",
  velum: "0x342e41d710b7e03A18CBe0feADB356884a673A0F",
}, window.VELUM_CFG || {});
const TASK_T = "tuple(address client,uint64 deadline,uint32 reviewPeriod,uint8 status,address provider,uint64 stamp,uint16 feeBps,uint128 amount,uint128 bond,bytes32 termsHash,bytes32 proofHash,string uri)";
const TASKS_ABI = [
  "function createTask(address provider,uint256 amount,uint256 deadline,uint256 reviewPeriod,bytes32 termsHash,string uri) returns (uint256)",
  "function accept(uint256 id)", "function decline(uint256 id)", "function cancel(uint256 id)",
  "function submit(uint256 id,bytes32 proofHash,string uri)", "function approve(uint256 id)", "function claim(uint256 id)",
  "function reject(uint256 id,bytes32 reasonHash)", "function refundRejected(uint256 id)", "function dispute(uint256 id)",
  "function vote(uint256 id,bool forProvider)", "function resolve(uint256 id)",
  "function isGuardian(address who,uint256 since) view returns (bool)", "function hasVoted(uint256,address) view returns (bool)",
  "function bondFor(uint256 amount) view returns (uint256)", "function guardianThreshold() view returns (uint256)",
  "function taskCount() view returns (uint256)", `function getTask(uint256 id) view returns (${TASK_T})`,
  "function getDispute(uint256 id) view returns (uint256 openedAt,uint256 forProvider,uint256 forClient,address[] voters)",
  "function tasksOf(address who) view returns (uint256[])",
  "event TaskCreated(uint256 indexed id,address indexed client,address indexed provider,uint256 amount,uint256 deadline,uint256 reviewPeriod,bytes32 termsHash,string uri)",
  "event TaskSubmitted(uint256 indexed id,address indexed provider,bytes32 proofHash,string uri)",
];
const ERC20_ABI = ["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)"];
const STAKE_ABI = [
  "function stake(uint256)", "function requestWithdraw(uint256)", "function cancelWithdraw()", "function withdraw()",
  "function accounts(address) view returns (uint128 staked,uint128 pending,uint64 unlockAt,uint64 lastIncrease)",
];
const STATUS = ["Open", "Assigned", "Submitted", "Rejected", "Disputed", "Released", "Refunded", "Split"];
const DISPUTE_WINDOW = 48 * 3600, VOTE_PERIOD = 48 * 3600;
const $ = (id) => document.getElementById(id);
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const same = (a, b) => a && b && a.toLowerCase() === b.toLowerCase();
const usd = (v) => Number(ethers.formatUnits(v, 6)).toLocaleString(undefined, { maximumFractionDigits: 2 });
const vel = (v) => Number(ethers.formatUnits(v, 18)).toLocaleString(undefined, { maximumFractionDigits: 0 });
const now = () => Math.floor(Date.now() / 1000);
const when = (t) => { const d = t - now(), a = Math.abs(d), u = a > 86400 ? Math.round(a / 86400) + "d" : a > 3600 ? Math.round(a / 3600) + "h" : Math.max(1, Math.round(a / 60)) + "m"; return d >= 0 ? "in " + u : u + " ago"; };
const link = (s) => /^https?:\/\/\S+$/.test(s) ? `<a href="${esc(s)}" target="_blank" rel="noopener nofollow">${esc(s)}</a>` : esc(s);
const addr = (a) => a === Z ? "anyone" : `<a href="${CFG.explorer}/address/${a}" target="_blank" rel="noopener">${same(a, S.me) ? "you" : short(a)}</a>`;

const rpcs = [CFG.rpc, "https://rpc.elysp.com", "https://rpc-live.elysp.com"].filter((u, i, a) => a.indexOf(u) === i);
const reader = new ethers.FallbackProvider(rpcs.map((u, i) => ({ provider: new ethers.JsonRpcProvider(u, CFG.chainId, { staticNetwork: true, batchMaxCount: 1 }), priority: i + 1, weight: 1, stallTimeout: 2500 })), CFG.chainId, { quorum: 1 });
const tasksR = new ethers.Contract(CFG.tasks, TASKS_ABI, reader);
const stakeR = new ethers.Contract(CFG.staking, STAKE_ABI, reader);
const usdcR = new ethers.Contract(CFG.usdc, ERC20_ABI, reader);
const velR = new ethers.Contract(CFG.velum, ERC20_ABI, reader);
const LIVE = CFG.tasks !== Z && CFG.staking !== Z;
const S = { me: null, signer: null, tab: "open", tasks: new Map(), disputes: new Map(), proofs: new Map(), mine: [], extra: new Set(), count: 0, threshold: 0n, acct: null, busy: false, timer: null };

function toast(t) { const el = $("toast"); el.textContent = t; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 2600); }
function err(e) { const m = e?.shortMessage || e?.info?.error?.message || e?.reason || e?.message || String(e); toast(m.length > 120 ? m.slice(0, 120) + "…" : m); console.error(e); }
const W = (a, abi) => new ethers.Contract(a, abi, S.signer);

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
    $("createbtn").disabled = false;
    eth.on?.("accountsChanged", () => location.reload());
    eth.on?.("chainChanged", () => location.reload());
    await refresh();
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
    toast("Done");
    return r;
  } catch (e) { err(e); return null; }
  finally { S.busy = false; await refresh(); }
}

async function approveIf(token, spender, amount) {
  const have = await new ethers.Contract(token, ERC20_ABI, reader).allowance(S.me, spender);
  if (have >= amount) return true;
  return !!(await send("Approving", () => W(token, ERC20_ABI).approve(spender, amount)));
}

async function loadTask(id) {
  const t = await tasksR.getTask(id);
  const task = { id, client: t.client, deadline: Number(t.deadline), review: Number(t.reviewPeriod), status: Number(t.status), provider: t.provider, stamp: Number(t.stamp), feeBps: Number(t.feeBps), amount: t.amount, bond: t.bond, terms: t.termsHash, proof: t.proofHash, uri: t.uri };
  if (task.status === 2) task.bondFor = await tasksR.bondFor(task.amount);
  S.tasks.set(id, task);
  if (task.status === 4 || task.status === 7 || (task.status >= 5 && S.disputes.has(id))) {
    const d = await tasksR.getDispute(id);
    const voted = S.me ? await tasksR.hasVoted(id, S.me) : false;
    const eligible = S.me && task.status === 4 ? await tasksR.isGuardian(S.me, d.openedAt) : false;
    S.disputes.set(id, { openedAt: Number(d.openedAt), fp: Number(d.forProvider), fc: Number(d.forClient), voted, eligible });
  }
  if (task.proof !== ethers.ZeroHash && !S.proofs.has(id)) {
    try {
      const logs = await tasksR.queryFilter(tasksR.filters.TaskSubmitted(id), CFG.fromBlock);
      if (logs.length) S.proofs.set(id, logs[logs.length - 1].args.uri);
    } catch { /* RPC log range limits: proof hash is still shown */ }
  }
  return task;
}

async function refresh() {
  if (!LIVE) return;
  try {
    S.count = Number(await tasksR.taskCount());
    S.threshold = await tasksR.guardianThreshold();
    const recent = []; for (let i = S.count - 1; i >= 0 && i >= S.count - 40; i--) recent.push(i);
    S.mine = S.me ? (await tasksR.tasksOf(S.me)).map(Number) : [];
    const ids = [...new Set([...recent, ...S.mine, ...S.extra])];
    for (let i = 0; i < ids.length; i += 8) await Promise.all(ids.slice(i, i + 8).map(loadTask));
    if (S.me) {
      const [bu, bv, a] = await Promise.all([usdcR.balanceOf(S.me), velR.balanceOf(S.me), stakeR.accounts(S.me)]);
      S.acct = { usdc: bu, velum: bv, staked: a.staked, pending: a.pending, unlockAt: Number(a.unlockAt) };
    }
  } catch (e) { console.error(e); }
  render();
}

function actions(t) {
  const me = S.me, isC = same(me, t.client), isP = same(me, t.provider), b = [];
  const btn = (act, label, dark) => b.push(`<button class="btn ${dark ? "btn-dark" : "btn-light"}" data-act="${act}" data-id="${t.id}"${S.busy ? " disabled" : ""}>${label}</button>`);
  const n = now(), reviewEnd = t.stamp + t.review, dispEnd = t.stamp + DISPUTE_WINDOW;
  if (!me) return "";
  if (t.status === 0) {
    if (!isC && (t.provider === Z || isP) && n <= t.deadline) btn("accept", "Accept task");
    if (isP) btn("decline", "Decline", true);
    if (isC && (t.provider === Z || n > t.deadline)) btn("cancel", "Cancel & refund", true);
  } else if (t.status === 1) {
    if (isP && n <= t.deadline) b.push(`<input class="mono" id="proof-${t.id}" maxlength="512" placeholder="Link or note for the deliverable">`), btn("submit", "Submit proof");
    if (isC && n > t.deadline) btn("cancel", "Refund (missed deadline)", true);
  } else if (t.status === 2) {
    if (isC && n < reviewEnd) btn("approve", "Approve & pay"), btn("reject", `Reject (bond ${usd(t.bondFor ?? 0n)} USDC)`, true);
    if (n >= reviewEnd) btn("claim", "Release to provider");
  } else if (t.status === 3) {
    if (isP && n < dispEnd) btn("dispute", `Dispute (bond ${usd(t.bond)} USDC)`);
    if (n >= dispEnd) btn("refundRejected", "Refund client", true);
  } else if (t.status === 4) {
    const d = S.disputes.get(t.id);
    if (d && n < d.openedAt + VOTE_PERIOD && !d.voted && d.eligible && !isC && !isP) btn("voteP", "Vote: provider"), btn("voteC", "Vote: client", true);
    if (d && n >= d.openedAt + VOTE_PERIOD) btn("resolve", "Resolve dispute");
  }
  return b.length ? `<div class="job-a">${b.join("")}</div>` : "";
}

function card(t) {
  const d = S.disputes.get(t.id), proof = S.proofs.get(t.id);
  const role = same(S.me, t.client) ? "CLIENT" : same(S.me, t.provider) ? "PROVIDER" : "";
  const n = now();
  let note = "";
  if (t.status === 0 || t.status === 1) note = `Deadline ${when(t.deadline)}`;
  else if (t.status === 2) note = `Auto-release ${when(t.stamp + t.review)}`;
  else if (t.status === 3) note = `Dispute window closes ${when(t.stamp + DISPUTE_WINDOW)}`;
  else if (t.status === 4 && d) note = `Votes ${d.fp} provider · ${d.fc} client · voting ends ${when(d.openedAt + VOTE_PERIOD)}${d.voted ? " · you voted" : ""}${!d.eligible && !d.voted && S.me && n < d.openedAt + VOTE_PERIOD ? " · stake ≥ " + vel(S.threshold) + " $VELUM before a dispute opens to vote" : ""}`;
  else if (d) note = `Final votes ${d.fp} provider · ${d.fc} client`;
  return `<article class="job">
    <div class="job-h"><b>#${t.id}</b><span class="tag s ${STATUS[t.status]}">${STATUS[t.status].toUpperCase()}</span>${role ? `<span class="tag">${role}</span>` : ""}<span class="amt">${usd(t.amount)} USDC</span></div>
    <p class="job-d">${link(t.uri || "(no brief)")}</p>
    <div class="job-m"><span><i>CLIENT</i>${addr(t.client)}</span><span><i>PROVIDER</i>${addr(t.provider)}</span><span><i>REVIEW</i>${Math.round(t.review / 86400)}d</span></div>
    ${t.proof !== ethers.ZeroHash ? `<div class="job-x ok">${proof != null ? link(proof) : "Proof " + short(t.proof)}</div>` : ""}
    ${note ? `<p class="job-n">${note}</p>` : ""}
    ${actions(t)}
  </article>`;
}

function render() {
  if (!LIVE) return;
  if (S.me && S.acct) {
    const a = S.acct;
    $("me").textContent = `${short(S.me)} · ${usd(a.usdc)} USDC · ${vel(a.velum)} $VELUM`;
    $("s-staked").textContent = vel(a.staked); $("s-bal").textContent = vel(a.velum); $("s-pending").textContent = vel(a.pending);
    const g = a.staked >= S.threshold;
    $("s-hint").textContent = a.pending > 0n
      ? (now() >= a.unlockAt ? "Unstaked $VELUM is ready to withdraw." : `Unstaking unlocks ${when(a.unlockAt)}. Unstaking more restarts the 24h timer.`)
      : g ? "You are a Guardian. You can vote on disputes opened after your last stake." : `Stake ${vel(S.threshold)} $VELUM to become a Guardian. Unstaking takes 24 hours.`;
    $("s-stake").disabled = S.busy; $("s-unstake").disabled = S.busy || a.staked === 0n;
    $("s-withdraw").disabled = S.busy || a.pending === 0n || now() < a.unlockAt;
  }
  const all = [...S.tasks.values()].sort((x, y) => y.id - x.id);
  const list = S.tab === "open" ? all.filter((t) => t.status === 0 && now() <= t.deadline && (t.provider === Z || same(t.provider, S.me)))
    : S.tab === "disputes" ? all.filter((t) => t.status === 4 || t.status === 3)
    : all.filter((t) => S.mine.includes(t.id) || S.extra.has(t.id));
  const empty = S.tab === "mine" ? (S.me ? "No tasks yet. Post one on the left." : "Connect a wallet to see your tasks.") : S.tab === "open" ? "No open tasks right now." : "No active disputes.";
  $("tasks").innerHTML = list.length ? list.map(card).join("") : `<p class="mm-empty mono">${empty}</p>`;
}

async function act(name, id) {
  const t = S.tasks.get(id), c = W(CFG.tasks, TASKS_ABI);
  if (name === "submit") {
    const v = $("proof-" + id).value.trim();
    if (!v) return toast("Add a link or note for the deliverable");
    if (new TextEncoder().encode(v).length > 512) return toast("Max 512 bytes");
    return send("Submitting", () => c.submit(id, ethers.id(v), v));
  }
  if (name === "reject") {
    const bond = await tasksR.bondFor(t.amount);
    if (!(await approveIf(CFG.usdc, CFG.tasks, bond))) return;
    return send("Rejecting", () => c.reject(id, ethers.ZeroHash));
  }
  if (name === "dispute") {
    if (!(await approveIf(CFG.usdc, CFG.tasks, t.bond))) return;
    return send("Opening dispute", () => c.dispute(id));
  }
  if (name === "voteP" || name === "voteC") return send("Voting", () => c.vote(id, name === "voteP"));
  return send(name[0].toUpperCase() + name.slice(1) + "ing", () => c[name](id));
}

$("tasks").onclick = (e) => {
  const b = e.target.closest("button[data-act]");
  if (b) act(b.dataset.act, Number(b.dataset.id)).catch(err);
};
$("tabs").onclick = (e) => {
  const b = e.target.closest("button[data-t]"); if (!b) return;
  S.tab = b.dataset.t;
  document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("on", x === b));
  render();
};
$("newtask").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const brief = $("f-brief").value.trim();
    if (!brief) return toast("Write a brief");
    if (new TextEncoder().encode(brief).length > 512) return toast("Brief max 512 bytes");
    const p = $("f-provider").value.trim();
    if (p && !ethers.isAddress(p)) return toast("Provider must be a 0x address");
    if (p && same(p, S.me)) return toast("You can't hire yourself");
    const amt = ethers.parseUnits($("f-amount").value.trim() || "0", 6);
    if (amt <= 0n) return toast("Enter the pay in USDC");
    if (S.acct && S.acct.usdc < amt) return toast("Not enough USDC");
    if (!(await approveIf(CFG.usdc, CFG.tasks, amt))) return;
    const deadline = now() + Number($("f-deadline").value);
    const r = await send("Posting task", () => W(CFG.tasks, TASKS_ABI).createTask(p ? ethers.getAddress(p) : Z, amt, deadline, Number($("f-review").value), ethers.id(brief), brief));
    if (r) { $("newtask").reset(); S.tab = "mine"; document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("on", x.dataset.t === "mine")); render(); }
  } catch (e2) { err(e2); }
};
const amt18 = () => { const v = $("s-amount").value.trim(); const a = v ? ethers.parseUnits(v, 18) : 0n; if (a <= 0n) throw new Error("Enter an amount"); return a; };
$("s-stake").onclick = async () => { try { const a = amt18(); if (await approveIf(CFG.velum, CFG.staking, a)) await send("Staking", () => W(CFG.staking, STAKE_ABI).stake(a)); } catch (e) { err(e); } };
$("s-unstake").onclick = async () => { try { const a = amt18(); await send("Unstaking", () => W(CFG.staking, STAKE_ABI).requestWithdraw(a)); } catch (e) { err(e); } };
$("s-withdraw").onclick = () => send("Withdrawing", () => W(CFG.staking, STAKE_ABI).withdraw());
$("lookup").onsubmit = async (e) => {
  e.preventDefault();
  const n = Number($("lk").value);
  if (!Number.isInteger(n) || n < 0 || n >= S.count) return toast("Task not found");
  S.extra.add(n); $("lk").value = ""; await loadTask(n);
  S.tab = "mine"; document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("on", x.dataset.t === "mine")); render();
};
$("connect").onclick = () => (S.me || !LIVE ? null : connect());
$("burger").onclick = () => { $("burger").classList.toggle("open"); $("links").classList.toggle("open"); };

if (!LIVE) {
  $("connect").textContent = "Launching soon"; $("connect").disabled = true;
  $("notice").hidden = false; $("bar").hidden = true;
  $("pill").lastChild.textContent = "COMING TO ELYSIUM";
  $("foot").textContent = `Contract deployment to ${CFG.name} mainnet (chain ${CFG.chainId}) is in progress.`;
  $("tasks").innerHTML = '<p class="mm-empty mono">Tasks open here once the contracts are live.</p>';
  document.querySelectorAll("#newtask input,#newtask textarea,#newtask select,#stake input,#lookup input").forEach((x) => (x.disabled = true));
} else {
  $("foot").innerHTML = `<a href="${CFG.explorer}/address/${CFG.tasks}" target="_blank" rel="noopener">Tasks contract</a> · <a href="${CFG.explorer}/address/${CFG.staking}" target="_blank" rel="noopener">Staking contract</a> · Unaudited. Keep amounts small.`;
  refresh(); S.timer = setInterval(refresh, 12000);
  if (window.ethereum?.selectedAddress) connect();
}
