// Shared wallet + x402 (Velum Call) helpers for /call and /router.
import { ethers } from "/vendor/ethers-6.13.4.min.js";

export { ethers };
export const CFG = { chainId: 99901, chainHex: "0x1863d", rpc: "https://rpc.elysium.kinetiq.xyz", explorer: "https://elyscan.live", usdc: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65" };
const ERC20 = ["function allowance(address,address) view returns (uint256)", "function nonces(address) view returns (uint256)", "function balanceOf(address) view returns (uint256)"];
const AUTH = { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] };
const PERMIT = { Permit: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] };
const BUDGET = 10_000_000n;

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
export const usd = (v) => Number(ethers.formatUnits(v, 6)).toLocaleString(undefined, { maximumFractionDigits: 6 });
export const reader = new ethers.JsonRpcProvider(CFG.rpc, CFG.chainId, { staticNetwork: true, batchMaxCount: 1 });
export const W = { me: null, signer: null };

export function toast(t) { const el = $("toast"); el.textContent = t; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 2800); }
export function err(e) { const m = e?.shortMessage || e?.info?.error?.message || e?.message || String(e); toast(m.length > 140 ? m.slice(0, 140) + "…" : m); console.error(e); }

export async function connect() {
  const eth = window.ethereum;
  if (!eth) { toast("No wallet found. Install MetaMask or Rabby."); return false; }
  try {
    const [acc] = await eth.request({ method: "eth_requestAccounts" });
    try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CFG.chainHex }] }); }
    catch (e) {
      if (e.code !== 4902 && e?.data?.originalError?.code !== 4902) throw e;
      await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: CFG.chainHex, chainName: "Elysium", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: [CFG.rpc], blockExplorerUrls: [CFG.explorer] }] });
    }
    W.signer = await new ethers.BrowserProvider(eth, "any").getSigner(acc);
    W.me = ethers.getAddress(acc);
    $("connect").textContent = short(W.me);
    eth.on?.("accountsChanged", () => location.reload());
    return true;
  } catch (e) { err(e); return false; }
}

export const usdcBalance = (a) => new ethers.Contract(CFG.usdc, ERC20, reader).balanceOf(a).catch(() => null);

// Builds an X-PAYMENT header for an Elysium "exact" requirement (VelumPay authorization + permit on first use).
export async function sign(req) {
  const value = BigInt(req.maxAmountRequired), pay = req.extra.verifyingContract, chainId = Number(req.extra.chainId);
  const usdc = new ethers.Contract(req.asset, ERC20, reader);
  const payload = {};
  if ((await usdc.allowance(W.me, pay)) < value) {
    const pv = value > BUDGET ? value : BUDGET, deadline = Math.floor(Date.now() / 1000) + 3600;
    toast(`Sign a USDC permit (spend cap ${usd(pv)} USDC)`);
    const pd = req.extra.permitDomain || { name: "USDC", version: "1" };
    payload.permit = { value: pv.toString(), deadline: String(deadline), signature: await W.signer.signTypedData({ name: pd.name, version: pd.version, chainId, verifyingContract: req.asset }, PERMIT, { owner: W.me, spender: pay, value: pv, nonce: await usdc.nonces(W.me), deadline }) };
  }
  const authorization = { from: W.me, to: ethers.getAddress(req.payTo), value: value.toString(), validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 300), nonce: ethers.hexlify(ethers.randomBytes(32)) };
  toast(`Sign the payment: ${usd(value)} USDC`);
  payload.authorization = authorization;
  payload.signature = await W.signer.signTypedData({ name: req.extra.name, version: req.extra.version, chainId, verifyingContract: pay }, AUTH, authorization);
  return btoa(JSON.stringify({ x402Version: 1, scheme: "exact", network: "elysium", payload }));
}

// fetch -> 402 -> sign -> retry. Returns { res, req, paid } (res is the final response).
export async function payFetch(url, init = {}) {
  let res = await fetch(url, init);
  if (res.status !== 402) return { res, req: null, paid: null };
  const req = (await res.json()).accepts?.find((a) => a.scheme === "exact" && a.network === "elysium");
  if (!req) throw new Error("This API has no Elysium USDC payment option");
  const header = await sign(req);
  toast("Settling onchain…");
  for (let i = 0; i < 4; i++) {
    res = await fetch(url, { ...init, headers: { ...(init.headers || {}), "x-payment": header } });
    if (res.status !== 503) break;
    await new Promise((ok) => setTimeout(ok, 2500));
  }
  const pr = res.headers.get("x-payment-response");
  return { res, req, paid: pr ? JSON.parse(atob(pr)) : null };
}
