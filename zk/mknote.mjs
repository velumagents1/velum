// usage: node mknote.mjs <pool> <outfile>  -> writes note string (mode 600), prints deposit calldata
import fs from "fs";
import { ethers } from "ethers";
import { newNote, encodeNote } from "./v402-core.mjs";
const [pool, out] = process.argv.slice(2);
const n = newNote();
fs.writeFileSync(out, encodeNote(n, 99901, pool), { mode: 0o600, flag: "wx" });
console.log(new ethers.Interface(["function deposit(uint256)"]).encodeFunctionData("deposit", [n.commitment]));
