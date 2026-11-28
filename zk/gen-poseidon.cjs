const { poseidonContract } = require("circomlibjs");
const fs = require("fs");
fs.mkdirSync("../contracts/poseidon", { recursive: true });
for (const n of [1, 2]) fs.writeFileSync(`../contracts/poseidon/PoseidonT${n + 1}.hex`, poseidonContract.createCode(n));
console.log(JSON.stringify(poseidonContract.generateABI(2)).slice(0, 300));
