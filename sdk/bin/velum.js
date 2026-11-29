#!/usr/bin/env node
// velum CLI. Env: VELUM_PRIVATE_KEY (for writes/payments), VELUM_RPC, VELUM_BASE, VELUM_ROUTER_KEY.
import { ethers } from "ethers";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ELYSIUM, TASKS_ABI, elysiumProvider, VelumCall, VelumRouter, VelumTasks, VelumStaking } from "../src/index.js";

const HELP = `velum <command>

  services                           list paid APIs in the Call directory
  call <url> [--method M] [--data JSON] [--max USDC]
                                     call an x402 API, paying in USDC (default max 0.05)
  router key                         create a Router API key (saved to ~/.velum/router.json)
  router me | models                 usage and balance / model list
  router topup <1|5|20>              add prepaid USDC credit
  router chat "<prompt>" [--model M] one chat completion
  tasks list [--limit N] | get <id> | mine
  tasks create --amount USDC [--provider 0x..] [--terms TEXT] [--uri URI] [--days N] [--review N]
  tasks accept|decline|cancel|approve|claim|refund|resolve <id>
  tasks submit <id> --uri URI [--proof TEXT]
  tasks reject <id> [--reason TEXT]  (posts a USDC bond)
  tasks dispute <id>                 (posts a USDC bond)
  tasks vote <id> provider|client    (Guardians only)
  stake info [address] | stake <amount> | unstake <amount> | withdraw

Env: VELUM_PRIVATE_KEY, VELUM_RPC, VELUM_BASE, VELUM_ROUTER_KEY`;

const argv = process.argv.slice(2), pos = [], opt = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith("--")) opt[argv[i].slice(2)] = argv[i + 1]?.startsWith("--") || argv[i + 1] == null ? true : argv[++i];
  else pos.push(argv[i]);
}
const base = process.env.VELUM_BASE || ELYSIUM.base;
const provider = elysiumProvider(process.env.VELUM_RPC ? process.env.VELUM_RPC.split(",") : ELYSIUM.rpc);
const signer = () => {
  const k = process.env.VELUM_PRIVATE_KEY;
  if (!k) throw new Error("VELUM_PRIVATE_KEY is not set");
  return new ethers.Wallet(k, provider);
};
const cfgFile = join(homedir(), ".velum", "router.json");
const savedKey = () => { try { return JSON.parse(readFileSync(cfgFile, "utf8")).key; } catch { return null; } };
const routerKey = () => process.env.VELUM_ROUTER_KEY || savedKey() || (() => { throw new Error("no Router key: run `velum router key` or set VELUM_ROUTER_KEY"); })();
const out = (x) => console.log(typeof x === "string" ? x : JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
const id = () => { if (pos[2] == null || isNaN(+pos[2])) throw new Error("task id required"); return +pos[2]; };
const tx = (r) => ({ hash: r.hash, explorer: `${ELYSIUM.explorer}/tx/${r.hash}` });

async function main() {
  const [cmd, sub] = pos;
  if (!cmd || cmd === "help" || opt.help) return out(HELP);
  if (cmd === "services") {
    const d = await (await fetch(base + "/api/call/services")).json();
    return out((d.services || d).map((s) => ({ id: s.id, name: s.name, price: s.price ?? s.amount, url: s.url ?? s.endpoint })));
  }
  if (cmd === "call") {
    if (!sub) throw new Error("url required");
    const c = new VelumCall({ signer: signer(), provider, base });
    const r = await c.fetch(sub, { method: opt.method || (opt.data ? "POST" : "GET"), headers: opt.data ? { "content-type": "application/json" } : {}, body: opt.data }, { maxValue: ethers.parseUnits(String(opt.max || "0.05"), 6) });
    const t = await r.text();
    let body; try { body = JSON.parse(t); } catch { body = t; }
    return out({ status: r.status, payment: r.payment || null, body });
  }
  if (cmd === "router") {
    if (sub === "key") {
      const k = await new VelumRouter({ signer: signer(), provider, base }).createKey();
      mkdirSync(join(homedir(), ".velum"), { recursive: true });
      writeFileSync(cfgFile, JSON.stringify({ key: k }), { mode: 0o600 });
      return out({ key: k, saved: cfgFile, baseURL: base + "/api/router/v1" });
    }
    if (sub === "models") return out(await new VelumRouter({ base }).models());
    if (sub === "me") return out(await new VelumRouter({ base }).me(routerKey()));
    if (sub === "topup") return out(await new VelumRouter({ signer: signer(), provider, base }).topup(+(pos[2] || 1)));
    if (sub === "chat") {
      const d = await new VelumRouter({ base }).chat({ model: opt.model || "meta-llama/llama-3.3-70b-instruct", messages: [{ role: "user", content: pos.slice(2).join(" ") }] }, routerKey());
      return out(d.choices?.[0]?.message?.content ?? d);
    }
  }
  if (cmd === "tasks") {
    const ro = () => new VelumTasks({ provider }), rw = () => new VelumTasks({ signer: signer(), provider });
    switch (sub) {
      case "list": return out(await ro().list({ limit: +(opt.limit || 20) }));
      case "get": return out(await ro().get(id()));
      case "mine": return out(await rw().mine());
      case "create": {
        if (!opt.amount) throw new Error("--amount required");
        const r = await rw().create({ amount: opt.amount, provider: opt.provider || ethers.ZeroAddress, terms: opt.terms || "", uri: opt.uri || "", deadlineDays: +(opt.days || 7), reviewDays: +(opt.review || 3) });
        return out({ id: r.id, ...tx(r) });
      }
      case "accept": case "decline": case "cancel": case "approve": case "claim": case "resolve": case "dispute":
        return out(tx(await rw()[sub](id())));
      case "refund": return out(tx(await rw().refundRejected(id())));
      case "submit": return out(tx(await rw().submit(id(), { uri: opt.uri || "", proof: opt.proof || "" })));
      case "reject": return out(tx(await rw().reject(id(), opt.reason || "")));
      case "vote": {
        const side = pos[3];
        if (side !== "provider" && side !== "client") throw new Error("vote side: provider or client");
        return out(tx(await rw().vote(id(), side === "provider")));
      }
    }
  }
  if (cmd === "stake") {
    if (!sub || sub === "info") return out(await new VelumStaking({ provider, signer: pos[2] ? undefined : signer() }).info(pos[2]));
    if (sub === "withdraw") return out(tx(await new VelumStaking({ signer: signer(), provider }).withdraw()));
    if (sub === "unstake") return out(tx(await new VelumStaking({ signer: signer(), provider }).requestWithdraw(pos[2])));
    return out(tx(await new VelumStaking({ signer: signer(), provider }).stake(sub)));
  }
  throw new Error("unknown command, run `velum help`");
}

const reason = (e) => { try { return "reverted: " + new ethers.Interface(TASKS_ABI).parseError(e.data).name; } catch { return e.shortMessage || e.message; } };
main().catch((e) => { console.error("error:", reason(e)); process.exit(1); });
