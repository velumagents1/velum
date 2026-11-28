// usage: RPC=<send rpc> KEY_FILE=~/.velum-deployer.json node deploy.mjs <denominationEther>
// Deploys PoseidonT3, Groth16Verifier and V402Pool with raw legacy txs + retries (Elysium relay can be busy).
import fs from "fs";
import os from "os";
import { ethers } from "ethers";

const RPC = process.env.RPC || "https://rpc-live.elysp.com";
const CHAIN = BigInt(process.env.CHAIN || 99901);
const key = process.env.KEY || JSON.parse(fs.readFileSync((process.env.KEY_FILE || "~/.velum-deployer.json").replace("~", os.homedir()))).private_key;
const w = new ethers.Wallet(key);
const call = async (method, params) => (await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const art = (f, c) => JSON.parse(fs.readFileSync(`../contracts/out/${f}/${c}.json`));
let nonce = Number(BigInt((await call("eth_getTransactionCount", [w.address, "pending"])).result));
const gasPrice = BigInt(process.env.GAS_PRICE || 300000000);

async function create(name, data, gasLimit) {
  const raw = await w.signTransaction(ethers.Transaction.from({ type: 0, chainId: CHAIN, nonce, gasPrice, gasLimit, data, value: 0n }));
  const hash = ethers.Transaction.from(raw).hash;
  for (let i = 0; i < 30; i++) {
    const r = await call("eth_sendRawTransaction", [raw]);
    if (r.result || /already known|nonce too low/i.test(r.error?.message || "")) break;
    console.error(name, "retry:", r.error?.message); await sleep(10000);
  }
  for (let i = 0; i < 60; i++) {
    const r = await call("eth_getTransactionReceipt", [hash]);
    if (r.result) {
      if (r.result.status !== "0x1") throw new Error(name + " reverted " + hash);
      nonce++;
      console.log(name, r.result.contractAddress, "tx", hash, "gas", BigInt(r.result.gasUsed).toString());
      return { address: ethers.getAddress(r.result.contractAddress), tx: hash };
    }
    await sleep(3000);
  }
  throw new Error(name + " not mined " + hash);
}

const denom = ethers.parseEther(process.argv[2] || "0.01");
const h = await create("PoseidonT3", fs.readFileSync("../contracts/poseidon/PoseidonT3.hex", "utf8").trim(), 3000000n);
const v = await create("V402Verifier", art("V402Verifier.sol", "Groth16Verifier").bytecode.object, 2000000n);
const p = art("V402Pool.sol", "V402Pool");
const ctor = new ethers.Interface(p.abi).encodeDeploy([v.address, h.address, denom]);
const pool = await create("V402Pool", p.bytecode.object + ctor.slice(2), 6000000n);
const out = { V402Pool: pool.address, V402PoolTx: pool.tx, V402Verifier: v.address, V402VerifierTx: v.tx, PoseidonT3: h.address, PoseidonT3Tx: h.tx, V402Denomination: denom.toString() };
console.log(JSON.stringify(out));
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
