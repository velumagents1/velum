// usage: node send.mjs <to> <valueEther> [data]   (deployer key, raw legacy tx, retries on Elysium relay-busy)
import fs from "fs";
import os from "os";
import { ethers } from "ethers";
const RPC = process.env.RPC || "https://rpc-live.elysp.com";
const w = new ethers.Wallet(JSON.parse(fs.readFileSync(os.homedir() + "/.velum-deployer.json")).private_key);
const call = async (method, params) => (await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [to, val, data = "0x"] = process.argv.slice(2);
const nonce = Number(BigInt((await call("eth_getTransactionCount", [w.address, "pending"])).result));
const gasLimit = BigInt(process.env.GAS || (data === "0x" ? 21000 : 1200000));
const raw = await w.signTransaction(ethers.Transaction.from({ type: 0, chainId: 99901n, nonce, gasPrice: 300000000n, gasLimit, to, data, value: ethers.parseEther(val) }));
const hash = ethers.Transaction.from(raw).hash;
for (let i = 0; i < 30; i++) {
  const r = await call("eth_sendRawTransaction", [raw]);
  if (r.result || /already known|nonce too low/i.test(r.error?.message || "")) break;
  console.error("retry:", r.error?.message); await sleep(10000);
}
for (let i = 0; i < 60; i++) {
  const r = await call("eth_getTransactionReceipt", [hash]);
  if (r.result) { console.log(r.result.status === "0x1" ? "ok" : "REVERTED", hash, "gas", BigInt(r.result.gasUsed)); process.exit(r.result.status === "0x1" ? 0 : 1); }
  await sleep(3000);
}
throw new Error("not mined " + hash);
