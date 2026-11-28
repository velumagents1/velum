// Local v402 end-to-end test against anvil (chain 99901 on :8545).
import fs from "fs";
import { ethers } from "ethers";
import * as snarkjs from "snarkjs";
import { newNote, encodeNote, decodeNote, spendInputs, prove, fetchCommitments, POOL_ABI } from "./v402-core.mjs";

const rpc = new ethers.JsonRpcProvider(process.env.RPC || "http://127.0.0.1:8545");
const keys = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
];
const [depositor, relayer, merchant] = keys.map((k) => new ethers.NonceManager(new ethers.Wallet(k, rpc)));
const art = (f, c) => JSON.parse(fs.readFileSync(`../contracts/out/${f}/${c}.json`));
const ok = (c, m) => { if (!c) throw new Error("FAIL " + m); console.log("ok  " + m); };
const W = "build/withdraw_js/withdraw.wasm", Z = "build/withdraw_final.zkey";

const deploy = async (abi, bytecode, ...args) => {
  const c = await new ethers.ContractFactory(abi, bytecode, depositor).deploy(...args);
  await c.waitForDeployment();
  return c;
};
const poseidon = await deploy([], fs.readFileSync("../contracts/poseidon/PoseidonT3.hex", "utf8"));
const v = art("V402Verifier.sol", "Groth16Verifier");
const verifier = await deploy(v.abi, v.bytecode.object);
const p = art("V402Pool.sol", "V402Pool");
const DENOM = ethers.parseEther("0.01");
const poolC = await deploy(p.abi, p.bytecode.object, await verifier.getAddress(), await poseidon.getAddress(), DENOM);
const poolAddr = (await poolC.getAddress()).toLowerCase();
const pool = new ethers.Contract(poolAddr, POOL_ABI, depositor);
console.log("pool", poolAddr);

const notes = [newNote(), newNote(), newNote()];
for (const n of notes) {
  const r = await (await pool.deposit(n.commitment, { value: DENOM })).wait();
  console.log("deposit gas", r.gasUsed.toString());
}
const str = encodeNote(notes[1], 99901, poolAddr);
const note = decodeNote(str);
ok(note.commitment === notes[1].commitment, "note encode/decode roundtrip");
const leaves = await fetchCommitments(pool);
ok(leaves.length === 3, "3 commitments onchain");

const rAddr = await merchant.getAddress(), relAddr = await relayer.getAddress();
const fee = ethers.parseEther("0.0002"), memo = 0x1234abcdn;
const before = await rpc.getBalance(rAddr);
let t = Date.now();
const pf = await prove(snarkjs, spendInputs(note, leaves, { recipient: rAddr, relayer: relAddr, fee, memo }), W, Z);
console.log("prove ms", Date.now() - t);
const asRelayer = pool.connect(relayer);
const args = [pf.a, pf.b, pf.c, pf.root, pf.nullifierHash, pf.recipient, pf.relayer, pf.fee, pf.memo];
const bad = [...args]; bad[5] = await relayer.getAddress();
await asRelayer.withdraw.staticCall(...bad).then(() => ok(false, "tampered recipient rejected"), () => ok(true, "tampered recipient rejected"));
const bad2 = [...args]; bad2[8] = 99n;
await asRelayer.withdraw.staticCall(...bad2).then(() => ok(false, "tampered memo rejected"), () => ok(true, "tampered memo rejected"));
const rc = await (await asRelayer.withdraw(...args)).wait();
console.log("withdraw gas", rc.gasUsed.toString());
ok((await rpc.getBalance(rAddr)) - before === DENOM - fee, "merchant received denomination - fee");
const ev = rc.logs.map((l) => { try { return pool.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "Withdrawal");
ok(ev && ev.args.memo === memo && ev.args.recipient === rAddr, "Withdrawal event carries memo + recipient");
ok(await pool.spent(note.nullifierHash), "nullifier marked spent");
await asRelayer.withdraw.staticCall(...args).then(() => ok(false, "double spend rejected"), () => ok(true, "double spend rejected"));
const n0 = (await rpc.getTransaction(rc.hash)).from;
ok(n0.toLowerCase() === relAddr.toLowerCase(), "spend tx sent by relayer, not depositor");
console.log("ALL PASSED");
process.exit(0);
