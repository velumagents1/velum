// $VELUM holder perks. A holder proves a wallet with one gasless signature (the pass);
// the server reads its $VELUM balance (held + staked) and raises the daily limits for that wallet.
import { verifyMessage, getAddress } from "ethers";

export const VELUM_TOKEN = "0x342e41d710b7e03A18CBe0feADB356884a673A0F";
export const VELUM_STAKING_REWARDS = "0x25403080424abE546d49921b5E3992ea75aAac3C";
export const VELUM_GUARDIAN_STAKING = "0xD918fdabb29aB58dbC533769B622b5f856d8C21e";
const E18 = 10n ** 18n;
export const TIERS = [
  { name: "Whale", min: 10_000_000n * E18, chat: 250, agent: 10 },
  { name: "Holder", min: 1_000_000n * E18, chat: 100, agent: 10 },
];
const PASS_DAYS = 7;
const READS = ["https://rpc.montramarkets.xyz", "https://rpc.elysium.kinetiq.xyz", "https://rpc.elysp.com"];

export const passMessage = (address, day) =>
  `Velum holder pass\n\nWallet: ${address}\nIssued: ${day}\n\nSigning proves this wallet holds $VELUM so Velum can unlock holder limits. It costs no gas and sends no transaction.`;

export const tierFor = (balance) => TIERS.find((t) => balance >= t.min) || null;

const addrCall = (to, sel, a) => ({ to, data: sel + a.slice(2).padStart(64, "0") });
// token.balanceOf, rewards.balanceOf, guardian.activeStake
const READS_FOR = [[VELUM_TOKEN, "0x70a08231"], [VELUM_STAKING_REWARDS, "0x70a08231"], [VELUM_GUARDIAN_STAKING, "0x8d7ce096"]];

async function readBalances(env, a) {
  const body = JSON.stringify(READS_FOR.map(([to, sel], id) => ({ jsonrpc: "2.0", id, method: "eth_call", params: [addrCall(to, sel, a), "latest"] })));
  const urls = env.HOLDER_RPC ? [env.HOLDER_RPC] : READS;
  for (let round = 0; round < 2; round++) {
    for (const u of urls) {
      try {
        const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(6000) });
        const j = await r.json().catch(() => null);
        if (Array.isArray(j) && j.length === READS_FOR.length && j.every((x) => x?.result)) {
          return j.sort((x, y) => x.id - y.id).map((x) => BigInt(x.result === "0x" ? 0 : x.result));
        }
      } catch {}
    }
  }
  throw new Error("rpc");
}

// Wallet balance plus $VELUM staked in VelumStakingRewards and active Guardian stake.
export async function velumBalance(env, address) {
  const a = address.toLowerCase();
  const kv = env.RL, ck = "hb3:" + a;
  const hit = kv && (await kv.get(ck));
  if (hit) return BigInt(hit);
  const b = (await readBalances(env, a)).reduce((s, x) => s + x, 0n);
  if (kv) await kv.put(ck, b.toString(), { expirationTtl: 600 });
  return b;
}

// x-velum-pass: <address>.<YYYY-MM-DD>.<signature>
export async function holderFromRequest(request, env, now = Date.now()) {
  const raw = request.headers.get("x-velum-pass");
  if (!raw) return null;
  const [addr, day, sig] = raw.split(".");
  try {
    const address = getAddress(addr);
    const age = (now - Date.parse(day + "T00:00:00Z")) / 86400000;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !(age >= -1 && age < PASS_DAYS)) return { error: "Holder pass expired, sign a new one" };
    if (getAddress(verifyMessage(passMessage(address, day), sig)) !== address) return { error: "Invalid holder pass" };
    const balance = await velumBalance(env, address);
    return { address, balance, tier: tierFor(balance) };
  } catch (e) {
    return e.message === "rpc" ? null : { error: "Invalid holder pass" };
  }
}
