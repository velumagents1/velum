// v402 note, Merkle tree and proof helpers. Shared by the browser app, the SDK and tests.
import { poseidon1 } from "poseidon-lite/poseidon1";
import { poseidon2 } from "poseidon-lite/poseidon2";

export const FIELD = 21888242871839275222246405745257894186394575701042327255885658330852209125617n;
export const LEVELS = 20;

const hex = (n, bytes = 32) => "0x" + BigInt(n).toString(16).padStart(bytes * 2, "0");

function rand248() {
  const b = new Uint8Array(31);
  globalThis.crypto.getRandomValues(b);
  return BigInt("0x" + [...b].map((x) => x.toString(16).padStart(2, "0")).join(""));
}

function fromSecrets(nullifier, secret) {
  return { nullifier, secret, commitment: poseidon2([nullifier, secret]), nullifierHash: poseidon1([nullifier]) };
}

export function newNote() {
  return fromSecrets(rand248(), rand248());
}

export function encodeNote(note, chainId, pool) {
  return `v402-${chainId}-${pool.toLowerCase()}-${hex(note.nullifier, 31).slice(2)}${hex(note.secret, 31).slice(2)}`;
}

export function decodeNote(str) {
  const m = /^v402-(\d+)-(0x[0-9a-f]{40})-([0-9a-f]{124})$/.exec(str.trim().toLowerCase());
  if (!m) throw new Error("Invalid v402 note");
  const n = fromSecrets(BigInt("0x" + m[3].slice(0, 62)), BigInt("0x" + m[3].slice(62)));
  return { ...n, chainId: Number(m[1]), pool: m[2] };
}

let ZEROS;
function zeros() {
  if (!ZEROS) {
    ZEROS = [0n];
    for (let i = 1; i <= LEVELS; i++) ZEROS.push(poseidon2([ZEROS[i - 1], ZEROS[i - 1]]));
  }
  return ZEROS;
}

export function merklePath(leaves, index) {
  const z = zeros();
  let layer = leaves.map(BigInt);
  const pathElements = [], pathIndices = [];
  let idx = index;
  for (let lvl = 0; lvl < LEVELS; lvl++) {
    const sib = idx ^ 1;
    pathElements.push(sib < layer.length ? layer[sib] : z[lvl]);
    pathIndices.push(idx & 1);
    const next = [];
    for (let i = 0; i < layer.length; i += 2) next.push(poseidon2([layer[i], i + 1 < layer.length ? layer[i + 1] : z[lvl]]));
    layer = next;
    idx >>= 1;
  }
  return { root: layer.length ? layer[0] : z[LEVELS], pathElements, pathIndices };
}

export function spendInputs(note, leaves, { recipient, relayer, fee, memo }) {
  const index = leaves.findIndex((l) => BigInt(l) === note.commitment);
  if (index < 0) throw new Error("Note not found in pool");
  const { root, pathElements, pathIndices } = merklePath(leaves, index);
  return {
    root, nullifierHash: note.nullifierHash,
    recipient: BigInt(recipient), relayer: BigInt(relayer), fee: BigInt(fee), memo: BigInt(memo),
    nullifier: note.nullifier, secret: note.secret, pathElements, pathIndices,
  };
}

export async function prove(snarkjs, inputs, wasm, zkey) {
  const str = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, Array.isArray(v) ? v.map(String) : String(v)]));
  const { proof } = await snarkjs.groth16.fullProve(str, wasm, zkey);
  return {
    a: [proof.pi_a[0], proof.pi_a[1]],
    b: [[proof.pi_b[0][1], proof.pi_b[0][0]], [proof.pi_b[1][1], proof.pi_b[1][0]]],
    c: [proof.pi_c[0], proof.pi_c[1]],
    root: hex(inputs.root), nullifierHash: hex(inputs.nullifierHash),
    recipient: hex(inputs.recipient, 20), relayer: hex(inputs.relayer, 20),
    fee: inputs.fee.toString(), memo: hex(inputs.memo),
  };
}

export const POOL_ABI = [
  "function denomination() view returns (uint256)",
  "function deposit(uint256 commitment) payable",
  "function withdraw(uint256[2] a, uint256[2][2] b, uint256[2] c, uint256 root, uint256 nullifierHash, address recipient, address relayer, uint256 fee, uint256 memo)",
  "function spent(uint256) view returns (bool)",
  "function committed(uint256) view returns (bool)",
  "function isKnownRoot(uint256) view returns (bool)",
  "function commitmentCount() view returns (uint256)",
  "function commitmentsRange(uint256 start, uint256 limit) view returns (uint256[])",
  "event Withdrawal(address indexed recipient, uint256 indexed nullifierHash, address indexed relayer, uint256 fee, uint256 memo)",
];

export async function fetchCommitments(pool) {
  const n = Number(await pool.commitmentCount());
  const out = [];
  for (let s = 0; s < n; s += 500) out.push(...(await pool.commitmentsRange(s, 500)));
  return out.map(BigInt);
}
