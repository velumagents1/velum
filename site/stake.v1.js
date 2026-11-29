import { ethers } from "/vendor/ethers-6.13.4.min.js";

const CFG = Object.assign({
  chainId: 99901, chainHex: "0x1863d", name: "Elysium", rpc: "https://rpc.elysium.kinetiq.xyz", explorer: "https://elyscan.live",
  staking: "0x2BA7D8ac30f0cd87B77F26B67F7538EC9b7e371B", token: "0x342e41d710b7e03A18CBe0feADB356884a673A0F", fromBlock: 12972791,
  logRpcs: ["https://rpc.elysium.kinetiq.xyz"], logStep: 500000,
}, window.VELUM_CFG || {});
const $ = (id) => document.getElementById(id);
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const E18 = 10n ** 18n, YEAR = 31536000n;
const TIERS = [{ name: "Whale", min: 10_000_000n * E18 }, { name: "Holder", min: 1_000_000n * E18 }];
const prov = (u) => new ethers.JsonRpcProvider(u, CFG.chainId, { staticNetwork: true, batchMaxCount: 1 });
const rpcs = CFG.readRpcs || ["https://rpc.montramarkets.xyz", CFG.rpc];
const reader = new ethers.FallbackProvider(rpcs.map((u, i) => ({ provider: prov(u), priority: i + 1, weight: 1, stallTimeout: 3000 })), CFG.chainId, { quorum: 1 });
const logReaders = CFG.logRpcs.map(prov);

const SABI = [
  "function totalStaked() view returns (uint256)", "function balanceOf(address) view returns (uint256)", "function earned(address) view returns (uint256)",
  "function rewardRate() view returns (uint256)", "function periodFinish() view returns (uint256)", "function pending() view returns (uint256)",
  "function totalRewardsAdded() view returns (uint256)", "function totalClaimed() view returns (uint256)",
  "function stake(uint256)", "function unstake(uint256)", "function claim() returns (uint256)", "function exit()", "function sync()",
  "function owner() view returns (address)", "function withdrawable() view returns (uint256)", "function withdrawRewards(uint256,address)",
  "event RewardsWithdrawn(address indexed to, uint256 amount, uint256 rate)",
  "event Staked(address indexed user, uint256 amount)", "event Unstaked(address indexed user, uint256 amount)",
  "event Claimed(address indexed user, uint256 amount)", "event RewardAdded(uint256 amount, uint256 rate, uint256 finish)",
];
const TABI = ["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)"];
const iface = new ethers.Interface(SABI);
const TOPICS = ["Staked", "Unstaked", "Claimed", "RewardAdded", "RewardsWithdrawn"].map((n) => iface.getEvent(n).topicHash);
const KIND = { Staked: "Stake", Unstaked: "Unstake", Claimed: "Claim", RewardAdded: "Reward", RewardsWithdrawn: "Withdraw" };
const staking = new ethers.Contract(CFG.staking, SABI, reader);
const token = new ethers.Contract(CFG.token, TABI, reader);

const S = { mode: "stake", signer: null, me: null, busy: "", d: null, at: 0, log: null };

function toast(t) { const el = $("toast"); el.textContent = t; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 2800); }
function err(e) { const m = e?.shortMessage || e?.info?.error?.message || e?.message || String(e); toast(m.length > 140 ? m.slice(0, 140) + "…" : m); console.error(e); }
function fmt(v, dp = 2) {
  const n = Number(ethers.formatEther(v));
  if (n >= 1e6) return (n / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 }) + "M";
  if (n >= 1e4) return Math.round(n).toLocaleString("en-US");
  return n.toLocaleString("en-US", { maximumFractionDigits: n > 0 && n < 1 ? 4 : dp });
}
const pct = (bps) => (Number(bps) / 100).toLocaleString("en-US", { maximumFractionDigits: Number(bps) < 100 ? 2 : 1 }) + "%";
function ago(ts) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  return s < 60 ? s + "s" : s < 3600 ? Math.floor(s / 60) + "m" : s < 86400 ? Math.floor(s / 3600) + "h" : Math.floor(s / 86400) + "d";
}
function left(sec) { const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`; }
const addrLink = (a) => `<a href="${CFG.explorer}/address/${a}" target="_blank" rel="noopener">${short(a)}</a>`;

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
    eth.on?.("accountsChanged", () => location.reload());
    await refresh();
    renderLists();
  } catch (e) { err(e); }
}

async function refresh() {
  try {
    const [total, rate, finish, pending, added, claimed] = await Promise.all([
      staking.totalStaked(), staking.rewardRate(), staking.periodFinish(), staking.pending(), staking.totalRewardsAdded(), staking.totalClaimed(),
    ]);
    const d = { total, rate, finish: Number(finish), pending, added, claimed };
    if (S.me) {
      [d.staked, d.earned, d.wallet, d.allow] = await Promise.all([
        staking.balanceOf(S.me), staking.earned(S.me), token.balanceOf(S.me), token.allowance(S.me, CFG.staking),
      ]);
    }
    if (S.me) {
      const owner = await staking.owner();
      d.isOwner = owner.toLowerCase() === S.me.toLowerCase();
      if (d.isOwner) d.withdrawable = await staking.withdrawable();
    }
    S.d = d; S.at = Date.now() / 1000;
    render();
  } catch (e) { console.error(e); }
}

function liveEarned() {
  const d = S.d;
  if (!d?.staked || d.total === 0n) return d?.earned ?? 0n;
  const now = Math.min(Date.now() / 1000, d.finish), dt = Math.max(0, Math.floor(now - Math.min(S.at, d.finish)));
  return d.earned + (d.staked * d.rate * BigInt(dt)) / d.total;
}
function amount() { const v = $("amt").value.trim().replace(/,/g, ""); if (!v) return 0n; try { return ethers.parseEther(v); } catch { return null; } }
function problem() {
  if (!S.signer) return "Connect wallet first";
  if (!S.d?.wallet && S.d?.wallet !== 0n) return "Loading…";
  const a = amount();
  if (a === null) return "Amount is not a number";
  if (a === 0n) return S.mode === "stake" ? "Enter an amount to stake" : "Enter an amount to unstake";
  if (S.mode === "stake" && a > S.d.wallet) return "Not enough $VELUM in wallet";
  if (S.mode === "unstake" && a > S.d.staked) return "More than you staked";
  return "";
}
function render() {
  const d = S.d; if (!d) return;
  const now = Date.now() / 1000, live = d.rate > 0n && now < d.finish;
  $("s-total").textContent = fmt(d.total) + " $VELUM";
  $("s-rate").textContent = live ? fmt(d.rate * 604800n) + " / week" : "Nothing yet";
  $("s-ends").textContent = live ? "stream ends in " + left(d.finish - now) : d.pending > 0n ? fmt(d.pending) + " waiting to stream" : "waiting for a top-up";
  $("s-apr").textContent = live && d.total > 0n ? pct((d.rate * YEAR * 10000n) / d.total) : "—";
  $("s-added").textContent = fmt(d.added) + " $VELUM";
  const wd = S.log?.wd || 0n;
  $("s-claimed").textContent = fmt(d.claimed) + " claimed so far" + (wd > 0n ? " · " + fmt(wd) + " taken back" : "");
  $("own").hidden = !d.isOwner;
  if (d.isOwner) { $("o-amt").textContent = fmt(d.withdrawable); $("o-go").disabled = busy0(); $("o-go").textContent = S.busy === "own" ? "Withdrawing…" : "Withdraw to owner wallet"; }
  $("wait").hidden = !(d.pending > 0n);
  $("w-amt").textContent = fmt(d.pending);
  if (S.me) {
    $("p-staked").textContent = fmt(d.staked);
    $("p-wallet").textContent = fmt(d.wallet);
    $("p-share").textContent = d.total > 0n ? pct((d.staked * 10000n) / d.total) : "0%";
    const t = TIERS.find((x) => d.staked + d.wallet >= x.min);
    $("p-tier").textContent = t ? t.name : "Below 1M";
  }
  tick();
  const p = problem(), busy = !!S.busy;
  const needApprove = S.mode === "stake" && !p && S.d.allow < amount();
  $("go").disabled = !!p || busy;
  $("go").innerHTML = S.busy === "go" ? (S.mode === "stake" ? "Staking…" : "Unstaking…") : p || (S.mode === "stake" ? (needApprove ? "Approve + stake" : "Stake") : "Unstake") + ' <span class="arr">→</span>';
  $("claim").disabled = busy || !S.me || liveEarned() === 0n;
  $("exit").disabled = busy || !S.me || !(d.staked > 0n);
  $("sync").disabled = busy;
  $("claim").textContent = S.busy === "claim" ? "Claiming…" : "Claim rewards";
  $("exit").textContent = S.busy === "exit" ? "Leaving…" : "Unstake all + claim";
}
function busy0() { return !!S.busy; }
function tick() { if (S.me && S.d) $("p-earned").textContent = fmt(liveEarned(), 4); }

async function send(kind, fn) {
  if (S.busy) return;
  S.busy = kind; render();
  try {
    const eth = window.ethereum; await ensureChain(eth);
    await fn(new ethers.Contract(CFG.staking, SABI, S.signer));
    $("amt").value = "";
  } catch (e) { err(e); }
  S.busy = ""; await refresh(); scan();
}
const wait = async (tx, label) => { toast(label + " sent…"); const r = await tx.wait(); if (r.status !== 1) throw new Error(label + " failed"); return r; };
function go() {
  const a = amount();
  send("go", async (c) => {
    if (S.mode === "stake") {
      if (S.d.allow < a) await wait(await new ethers.Contract(CFG.token, TABI, S.signer).approve(CFG.staking, a), "Approval");
      await wait(await c.stake(a), "Stake");
      toast("Staked " + fmt(a) + " $VELUM");
    } else {
      await wait(await c.unstake(a), "Unstake");
      toast("Unstaked " + fmt(a) + " $VELUM");
    }
  });
}

// Event log: cached in localStorage, then only new blocks are fetched.
const CK = "velum:stake:" + CFG.staking.toLowerCase();
function loadCache() {
  try { const c = JSON.parse(localStorage.getItem(CK)); if (c?.v === 2) return { last: c.last, tape: c.tape, wd: BigInt(c.wd || 0), net: Object.fromEntries(Object.entries(c.net).map(([k, v]) => [k, BigInt(v)])) }; } catch {}
  return { last: CFG.fromBlock - 1, tape: [], wd: 0n, net: {} };
}
function saveCache(L) {
  try { localStorage.setItem(CK, JSON.stringify({ v: 2, last: L.last, tape: L.tape, wd: (L.wd || 0n).toString(), net: Object.fromEntries(Object.entries(L.net).map(([k, v]) => [k, v.toString()])) })); } catch {}
}
async function getLogs(from, to) {
  const filter = { address: CFG.staking, topics: [TOPICS] };
  for (const p of logReaders) {
    try {
      const out = [];
      for (let a = from; a <= to; a += CFG.logStep) out.push(...(await p.getLogs({ ...filter, fromBlock: a, toBlock: Math.min(to, a + CFG.logStep - 1) })));
      return out;
    } catch (e) { console.warn("logs", e); }
  }
  const out = [];
  for (let a = from; a <= to; a += 9999) out.push(...(await reader.getLogs({ ...filter, fromBlock: a, toBlock: Math.min(to, a + 9998) })));
  return out;
}
let scanning = null;
function scan() { return (scanning ||= doScan().finally(() => (scanning = null))); }
async function doScan() {
  const L = S.log || loadCache();
  try {
    const head = await reader.getBlockNumber();
    if (head > L.last) {
      const logs = await getLogs(L.last + 1, head);
      for (const lg of logs) {
        const ev = iface.parseLog(lg); if (!ev) continue;
        const user = ev.name === "RewardAdded" || ev.name === "RewardsWithdrawn" ? null : ethers.getAddress(ev.args.user);
        const amt = ev.args.amount;
        if (ev.name === "RewardsWithdrawn") L.wd = (L.wd || 0n) + amt;
        if (ev.name === "Staked") L.net[user] = (L.net[user] || 0n) + amt;
        if (ev.name === "Unstaked") { L.net[user] = (L.net[user] || 0n) - amt; if (L.net[user] <= 0n) delete L.net[user]; }
        L.tape.unshift({ k: KIND[ev.name], u: user, a: amt.toString(), b: lg.blockNumber, tx: lg.transactionHash, i: lg.index });
      }
      L.tape.sort((x, y) => y.b - x.b || y.i - x.i);
      L.tape = L.tape.slice(0, 40);
      L.last = head;
      await Promise.all(L.tape.filter((t) => !t.ts).slice(0, 20).map(async (t) => { try { t.ts = (await reader.getBlock(t.b)).timestamp; } catch {} }));
      S.log = L; saveCache(L);
    } else S.log = L;
  } catch (e) { console.error(e); S.log = S.log || L; }
  renderLists();
}
function renderLists() {
  const L = S.log; if (!L) return;
  $("tape").innerHTML = L.tape.length ? L.tape.slice(0, 25).map((t) => `<li><span class="k ${t.k}">${t.k.toUpperCase()}</span>${t.u ? addrLink(t.u) : `<a href="${CFG.explorer}/tx/${t.tx}" target="_blank" rel="noopener">${t.k === "Withdraw" ? "Owner took back unstreamed rewards" : "Top-up · 7d stream"}</a>`}<span class="v">${t.k === "Unstake" || t.k === "Withdraw" ? "−" : "+"}${fmt(BigInt(t.a))}</span><span class="t">${t.ts ? ago(t.ts) : "#" + t.b}</span></li>`).join("") : '<li class="sk-empty">No activity yet. Be the first to stake.</li>';
  $("tape-n").textContent = L.tape.length ? `LAST ${Math.min(25, L.tape.length)}` : "";
  const top = Object.entries(L.net).sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0));
  const total = top.reduce((s, [, v]) => s + v, 0n);
  $("s-stakers").textContent = top.length + (top.length === 1 ? " staker" : " stakers");
  $("top-n").textContent = top.length ? top.length + " WALLETS" : "";
  $("top").innerHTML = top.length ? top.slice(0, 10).map(([a, v], i) => `<li${a === S.me ? ' class="me"' : ""}><span class="r">${i + 1}</span>${addrLink(a)}<span class="v">${fmt(v)}</span><span class="s">${total > 0n ? pct((v * 10000n) / total) : ""}</span></li>`).join("") : '<li class="sk-empty">No stakers yet.</li>';
}

document.querySelectorAll(".sk-tabs button").forEach((b) => b.addEventListener("click", () => {
  S.mode = b.dataset.m;
  document.querySelectorAll(".sk-tabs button").forEach((x) => x.classList.toggle("on", x === b));
  $("amt").value = ""; render();
}));
$("max").addEventListener("click", () => { if (!S.d || !S.me) return; $("amt").value = ethers.formatEther(S.mode === "stake" ? S.d.wallet : S.d.staked); render(); });
$("amt").addEventListener("input", render);
$("go").addEventListener("click", go);
$("claim").addEventListener("click", () => send("claim", async (c) => { await wait(await c.claim(), "Claim"); toast("Rewards claimed"); }));
$("exit").addEventListener("click", () => send("exit", async (c) => { await wait(await c.exit(), "Exit"); toast("Unstaked and claimed"); }));
$("o-max").addEventListener("click", () => { if (S.d?.isOwner) $("o-in").value = ethers.formatEther(S.d.withdrawable); });
$("o-go").addEventListener("click", () => {
  const v = $("o-in").value.trim().replace(/,/g, "");
  let a; try { a = v ? ethers.parseEther(v) : 0n; } catch { return toast("Amount is not a number"); }
  if (a <= 0n) return toast("Enter an amount to withdraw");
  send("own", async (c) => {
    const [w, rate, total] = await Promise.all([staking.withdrawable(), staking.rewardRate(), staking.totalStaked()]);
    const cap = total > 0n && w > rate * 120n ? w - rate * 120n : w;
    if (a > cap) a = cap;
    if (a <= 0n) throw new Error("Nothing left to withdraw");
    await wait(await c.withdrawRewards(a, S.me), "Withdraw");
    $("o-in").value = ""; toast("Withdrew " + fmt(a) + " $VELUM");
  });
});
$("sync").addEventListener("click", () => send("sync", async (c) => { await wait(await c.sync(), "Start"); toast("Rewards are streaming"); }));
$("connect").addEventListener("click", () => (S.me ? null : connect()));
$("burger").onclick = () => { $("burger").classList.toggle("open"); $("links").classList.toggle("open"); };
$("foot").innerHTML = `Contract <a href="${CFG.explorer}/address/${CFG.staking}" target="_blank" rel="noopener">${short(CFG.staking)}</a> · <a href="https://github.com/velumagents1/velum/blob/main/contracts/src/VelumStakingRewards.sol" target="_blank" rel="noopener">source</a> · no lock · not audited`;

refresh(); scan();
setInterval(refresh, 15000);
setInterval(scan, 30000);
setInterval(tick, 1000);
(async () => {
  try { const [acc] = (await window.ethereum?.request({ method: "eth_accounts" })) || []; if (acc) connect(); } catch {}
})();
