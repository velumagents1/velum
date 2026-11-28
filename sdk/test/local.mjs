// Local SDK test: anvil (8545) + `wrangler dev` (8787) with the anvil v402 pool in worker/.dev.vars.
import fs from "fs";
import { ethers } from "ethers";
import { V402, VelumAI, Veilnet } from "../src/index.js";

const BASE = process.env.BASE || "http://127.0.0.1:8787";
const prov = new ethers.JsonRpcProvider("http://127.0.0.1:8545", undefined, { batchMaxCount: 1 });
const A = new ethers.NonceManager(new ethers.Wallet("0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a", prov));
const B = new ethers.NonceManager(new ethers.Wallet("0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba", prov));
const ok = (c, m) => { if (!c) { console.log("FAIL", m); process.exit(1); } console.log("ok ", m); };

// v402
const saved = [];
const v = new V402({ signer: A, provider: prov, base: BASE, onNotes: (n) => saved.splice(0, saved.length, ...n), artifacts: { wasm: "../site/zk/v402-withdraw.wasm", zkey: "../site/zk/v402-withdraw.zkey" } });
const cfg = await v.config();
const note = await v.deposit({ pool: cfg.pool });
ok(note.startsWith("v402-99901-") && saved.includes(note), "deposit returns + persists note");
ok((await v.unspent(cfg.pool)).length >= 1, "note is unspent onchain");
const before = await prov.getBalance(cfg.payTo);
const r = await v.fetch(BASE + "/api/v402/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "Reply with exactly: sdk ok" }) });
const d = await r.json();
ok(r.status === 200 && /sdk ok/i.test(d.answer), "v402.fetch paid 402 and got answer: " + d.answer);
ok((await prov.getBalance(cfg.payTo)) - before === BigInt(cfg.denomination) - BigInt(cfg.relayerFee), "merchant got denomination - fee");
ok((await prov.getTransaction(r.v402.tx)).from.toLowerCase() === cfg.relayer.toLowerCase(), "payment tx sent by relayer");
ok(!saved.includes(note), "spent note dropped");
let threw = false; try { await v.pay((await (await fetch(BASE + "/api/v402/ask", { method: "POST", body: "{}" })).json()).accepts[0]); } catch { threw = true; }
ok(threw, "no notes left -> pay throws");

// Veilnet
const art = JSON.parse(fs.readFileSync("../contracts/out/Murmur.sol/Murmur.json"));
const mm = await new ethers.ContractFactory(art.abi, art.bytecode.object, A).deploy(); await mm.waitForDeployment();
const va = new Veilnet({ signer: A, address: await mm.getAddress() }), vb = new Veilnet({ signer: B, address: await mm.getAddress() });
await va.publishKey(); await vb.publishKey();
await va.send(await B.getAddress(), "bid 42"); await vb.send(await A.getAddress(), "counter 40");
const ib = await vb.inbox(), ia = await va.inbox({ peer: await B.getAddress() });
ok(ib.map((m) => m.text).join("|") === "bid 42|counter 40", "veilnet B reads thread: " + ib.map((m) => m.text).join("|"));
ok(ia.length === 2 && ia[1].text === "counter 40", "veilnet A reads thread");
const raw = (await mm.thread(await B.getAddress(), 0, 10))[1][0].ciphertext;
ok(!Buffer.from(raw.slice(2), "hex").toString().includes("bid"), "onchain is ciphertext only");

// Velum AI (free tier on local worker)
const ai = new VelumAI({ base: BASE });
ok((await ai.models()).length === 5, "velum ai lists 5 models");
const ans = await ai.chat({ model: "llama-3.3-70b", prompt: "Reply with exactly: ai ok" });
ok(/ai ok/i.test(ans), "velum ai streams answer: " + ans.trim());
console.log("ALL PASSED");
process.exit(0);
