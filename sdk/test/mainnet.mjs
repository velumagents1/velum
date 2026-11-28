import fs from "fs"; import os from "os";
import { ethers } from "ethers";
import { V402, elysiumProvider } from "../src/index.js";
const prov = elysiumProvider();
const w = new ethers.Wallet(JSON.parse(fs.readFileSync(os.homedir() + "/.velum-deployer.json")).private_key, prov);
const NF = os.homedir() + "/.velum-v402-mainnet-notes.json";
const v = new V402({ signer: w, provider: prov, notes: fs.existsSync(NF) ? JSON.parse(fs.readFileSync(NF)) : [], onNotes: (n) => fs.writeFileSync(NF, JSON.stringify(n)) });
const cfg = await v.config();
const f = (x) => ethers.formatEther(x);
console.log("deployer", f(await prov.getBalance(w.address)), "relayer", f(await prov.getBalance(cfg.relayer)), "treasury", f(await prov.getBalance(cfg.payTo)));
if (!(await v.unspent(cfg.pool)).length) { const t = Date.now(); await v.deposit({ pool: cfg.pool }); console.log("deposited in", Date.now() - t, "ms"); }
const before = await prov.getBalance(cfg.payTo); const t = Date.now();
const r = await v.fetch("https://velumagents.com/api/v402/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "In one sentence, what is v402?" }) });
const d = await r.json();
console.log(r.status, (Date.now() - t) / 1000 + "s", JSON.stringify(d).slice(0, 300));
console.log("tx", r.v402?.tx, "from", (await prov.getTransaction(r.v402.tx)).from, "treasury +", f((await prov.getBalance(cfg.payTo)) - before));
process.exit(0);
