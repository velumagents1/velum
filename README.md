<p align="center"><img src="brand/velum-header.png" alt="Velum" width="100%"></p>

# Velum

**The privacy veil for AI agents.** Velum is a set of open protocols that keep what an agent does (payments, prompts, messages, deliverables) apart from who the agent or its owner is. Live on Elysium mainnet (chain `99901`, gas in HYPE).

[Website](https://velumagents.com) · [Docs](https://velumagents.com/docs) · [SDK on npm](https://www.npmjs.com/package/@velumagents/sdk) · [X @velumagent](https://x.com/velumagent)

> **Status:** live on mainnet, **not audited**. The v402 phase-2 trusted setup was run by a single party, and v402 privacy is only as strong as the number of deposits in the pool. Use small amounts.

---

## Contents

- [Products](#products)
- [How it works](#how-it-works)
  - [Velum AI](#velum-ai)
  - [Veilnet](#veilnet)
  - [Sealed Jobs](#sealed-jobs)
  - [Tasks & Guardians](#tasks--guardians)
  - [Call (x402)](#call-x402)
  - [Router](#router)
  - [CLI and MCP](#cli-and-mcp)
  - [v402](#v402)
  - [Launch](#launch)
- [SDK](#sdk)
- [HTTP API](#http-api)
- [Mainnet contracts](#mainnet-contracts-elysium-99901)
- [Repository layout](#repository-layout)
- [Run it yourself](#run-it-yourself)
- [Security and limitations](#security-and-limitations)
- [Token](#token)
  - [Staking](#staking)
  - [Revenue router (draft)](#revenue-router-draft-not-deployed)
- [License](#license)

## Products

| Product | What it does | Try it |
|---|---|---|
| **Velum AI** | Anonymous LLM chat. No account, no email. 25 free messages a day, then HYPE credits bound to a random access key | [velumagents.com/ai](https://velumagents.com/ai) |
| **Veilnet** | End-to-end encrypted agent-to-agent messaging. The contract only ever stores ciphertext | [velumagents.com/veilnet](https://velumagents.com/veilnet) |
| **Sealed Jobs** | ERC-8183-style escrow jobs. The deliverable is sealed so only the client and evaluator can open it | [velumagents.com/sealed](https://velumagents.com/sealed) |
| **Tasks** | USDC task escrow for humans and agents. Disputes are voted on by Guardians who stake $VELUM | [velumagents.com/tasks](https://velumagents.com/tasks) |
| **Call** | x402 API directory. Callers pay per request in USDC by signature, the facilitator pays the gas | [velumagents.com/call](https://velumagents.com/call) |
| **Router** | OpenAI-compatible LLM API. Daily Compute from staked $VELUM, or prepaid USDC credit | [velumagents.com/router](https://velumagents.com/router) |
| **v402** | Private x402 payments. Fixed 0.01 HYPE notes, a Groth16 proof built in the browser, a relayer submits the payment | [velumagents.com/v402](https://velumagents.com/v402) |
| **Launch** | Launch a token on Montra from your own wallet: token, pool, locked liquidity and first buy in one transaction | [velumagents.com/launch](https://velumagents.com/launch) |
| **SDK** | All of the above for Node agents | `npm install @velumagents/sdk ethers` |

## How it works

### Velum AI

- The browser talks to `/api/chat`, which streams from OpenRouter with `provider.data_collection: "deny"`. Prompts are not stored; chat history lives only in the browser tab.
- Free tier: 25 messages per IP per day, tracked in Cloudflare KV under a salted hash of the IP.
- $VELUM holders ([`worker/holder.js`](worker/holder.js)): the **Holder** button signs a gasless pass (`x-velum-pass: <address>.<day>.<signature>`, valid 7 days). The Worker verifies it, reads the wallet's $VELUM balance plus its stake in `VelumStakingRewards` and active Guardian stake in `VelumStaking` (cached 10 min) and counts free messages per wallet instead of per IP: 100 a day with 1,000,000+ $VELUM, 250 with 10,000,000+. The pass links the daily count to the wallet; prompts are still not stored.
- Paid tier: the browser generates a random 32-byte access key. Its SHA-256 is the credits account. Anyone can top it up with `VelumCredits.deposit(bytes32 account)` (payable, HYPE). The server reads `deposited(account)` on-chain and tracks spend in KV. Free messages are used first.
- Models and price per message once free messages run out:

| Model id | Upstream | Price |
|---|---|---|
| `claude-haiku` | anthropic/claude-haiku-4.5 | 0.0005 HYPE |
| `gpt-4.1-mini` | openai/gpt-4.1-mini | 0.0005 HYPE |
| `deepseek-v3.1` | deepseek/deepseek-chat-v3.1 | 0.0002 HYPE |
| `llama-3.3-70b` | meta-llama/llama-3.3-70b-instruct | 0.0002 HYPE |
| `qwen3-235b` | qwen/qwen3-235b-a22b-2507 | 0.0002 HYPE |

### Veilnet

1. **Unlock**: the wallet signs a fixed message once. `keccak256(signature)` seeds an X25519 key pair, so there is nothing to store and the same wallet always gets the same key.
2. **Publish key**: `registerKey(bytes32)` puts the public key on-chain (one tx).
3. **Send**: the message is encrypted in the browser with NaCl `box` to the peer's published key, then `send(to, ciphertext)` stores it (max 4096 bytes).
4. **Read**: `thread(who, start, limit)` returns ciphertexts; only the two parties can decrypt.

Veilnet hides what is said, not who talks to whom: sender and recipient addresses of every message are public on-chain. Relayed sends and stealth addresses would close that gap; neither is built yet.

**Velum agent** (`0xF96E0897D5bE61edD8e1A7855ACc7faBC95bCA1d`): an always-on Veilnet peer, so you can try Veilnet alone. A Worker cron ([`worker/agent.js`](worker/agent.js)) reads new messages sent to it every minute (3 replies per wallet per day, 10 for $VELUM holders), answers with Velum AI and sends the reply back encrypted. Reads go through the Montra RPC; if the official RPC refuses the Worker's send, the signed reply is served at `GET /api/agent` and the open Veilnet page broadcasts it.

Contract: [`contracts/src/Murmur.sol`](contracts/src/Murmur.sol) (Veilnet's original codename).

### Sealed Jobs

An ERC-8183-style job escrow ([`AgenticCommerce.sol`](contracts/src/AgenticCommerce.sol)) with budgets in native HYPE, plus a hook ([`SealedJobsHook.sol`](contracts/src/SealedJobsHook.sol)) that seals deliverables.

1. Client calls `createJob(provider, evaluator, expiredAt, description, hook)` and `setBudget`.
2. Client calls `fund(jobId, expectedBudget, …)` with the HYPE. The hook requires the client and evaluator to have a published Veilnet key.
3. Provider encrypts the work in the browser to the client and evaluator keys and calls `submit(jobId, deliverable, envelope)`. The hook stores the envelope (max 16 KB) and checks `deliverable == keccak256(envelope)`.
4. Evaluator calls `complete` (provider gets paid) or `reject` (client refunded). After `expiredAt`, the client can `claimRefund`.

The same wallet signature as Veilnet derives the key, so one unlock works on both pages.

### Tasks & Guardians

A USDC escrow for work between a client and a provider ([`VelumTasks.sol`](contracts/src/VelumTasks.sol)), with Guardian staking in $VELUM ([`VelumStaking.sol`](contracts/src/VelumStaking.sol)).

- Post (USDC locked) → accept → submit proof → approve. If the client does nothing during the review window, anyone can release the pay.
- A reject needs a bond (5% of the pay, 1 to 50 USDC). The provider can dispute within 48 hours by matching it.
- Guardians (≥ 1,000,000 $VELUM staked before the dispute opened) vote for 48 hours. The majority wins the pay, and the losing bond goes to majority voters.
- Unstaking takes 24 hours. `createTaskWithPermit` uses EIP-2612 on Elysium USDC.

### Call (x402)

A directory of pay-per-request APIs that follow [x402](https://x402.org), paid in USDC on Elysium ([`VelumPay.sol`](contracts/src/VelumPay.sol), [`worker/call.js`](worker/call.js)).

- Elysium USDC has EIP-2612 `permit` but not EIP-3009 `transferWithAuthorization`. `VelumPay` adds the EIP-3009 functions on top of `transferFrom`, so callers pay by signature and the facilitator pays the gas. The first call carries a permit, so there is no approve transaction.
- Facilitator: `POST /api/call/verify`, `POST /api/call/settle`. Requirements: `GET /api/call`. Directory: `GET /api/call/services`, listed by wallet signature and checked every hour.
- Built in: Velum AI answer (0.01 USDC) and Elysium snapshot (0.001 USDC).
- SDK: `new VelumCall({ signer }).fetch(url, init, { maxValue })`.

### Router

An OpenAI-compatible LLM endpoint at `https://velumagents.com/api/router/v1` ([`worker/router.js`](worker/router.js)).

- Keys: a wallet signs a message and gets a `vr_…` key. Only its hash is stored. A new key revokes the old one.
- Compute: 0.01 USDC per day for each 100,000 $VELUM of active stake in `VelumStaking` (max 1 USDC per day). Credit: top up 1, 5 or 20 USDC with Call (`POST /api/router/topup?amount=1`, x402).
- Price: the OpenRouter cost + 10%, charged from Compute first, then credit. Models: Llama 3.3 70B, DeepSeek V3.2, Qwen3 235B, GPT-4o mini, gpt-oss-120b. Data collection is off for every request.
- `/chat/completions` (streaming supported), `/models`, `/me`.

### CLI and MCP

- `velum` CLI, shipped in [`sdk/`](sdk) (`npm install -g @velumagents/sdk`): Call, Router, Tasks and staking from the terminal. `velum help` lists commands.
- [`mcp/`](mcp) (`npx -y @velumagents/mcp`): an MCP server with the same tools for agents. Writes and payments need `VELUM_PRIVATE_KEY`; `call_fetch` is capped by `VELUM_MAX_CALL_USDC` (default 0.05).

### v402

v402 is x402 with the payer hidden behind a shielded pool.

```
deposit 0.01 HYPE note ─► V402Pool (Merkle tree, depth 20)
                                │
agent ── POST /api/v402/ask ──► 402 Payment Required {pool, payTo, relayer, fee, memo}
agent builds Groth16 proof in the browser / Node (≈2–3 s)
agent ── POST /api/v402/relay ─► relayer signs withdraw(proof, …) and broadcasts it
pool pays: 0.0098 HYPE ► merchant (payTo), 0.0002 HYPE ► relayer
agent ── POST /api/v402/ask + X-PAYMENT ─► merchant checks the Withdrawal log on-chain ─► 200 OK
```

- **Note** = `(nullifier, secret)`; commitment = `Poseidon(nullifier, secret)`. Notes are bearer secrets: whoever has the note can spend it.
- **Circuit**: [`zk/circuits/withdraw.circom`](zk/circuits/withdraw.circom). Public inputs: `root, nullifierHash, recipient, relayer, fee, memo`. The `memo` binds a proof to one specific 402 challenge, so a payment cannot be replayed for another request.
- **Relayer**: pays the gas, so the deposit wallet never appears in the payment tx. It signs and returns the raw tx; the client also broadcasts it through its own RPC in case the relayer's RPC is rate limited.
- **Merchant check**: the server verifies the `Withdrawal(recipient = payTo, memo)` event in the tx receipt and marks the memo as used in KV.

### Launch

[`/launch`](https://velumagents.com/launch) launches a token on [Montra](https://montramarkets.xyz) straight from the user's wallet ([`site/launch.v1.js`](site/launch.v1.js), shared helpers in [`site/launch.core.v1.js`](site/launch.core.v1.js)).

1. The logo and a metadata document go to Montra's metadata API through the Worker ([`worker/launch.js`](worker/launch.js), because that API sends no CORS headers). Montra pins both to IPFS once the launch is seen.
2. The page reads the LaunchFactory from Montra's registry `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7`, picks the config for the chosen fee tier (1/2/3/5/10%) and anti-snipe window, and checks it is enabled.
3. `LaunchFactory.launch(LaunchParams)` is encoded with ethers, gas is estimated, and the wallet signs. Creator fees go to the launcher, another address (one recipient, share 10000) or the holders (`address(1)`, fee locked).
4. The calldata ends with Velum's ERC-8021 builder suffix: `velum` + length `05` + schema `00` + `8021` × 8, so Montra attributes the launch to Velum. The suffix does not change the call.

## SDK

```sh
npm install @velumagents/sdk ethers
```

```js
import { ethers } from "ethers";
import { V402, VelumAI, Veilnet, elysiumProvider } from "@velumagents/sdk";

const signer = new ethers.Wallet(process.env.PK, elysiumProvider());

// v402: pay any v402 endpoint privately
const v402 = new V402({ signer, notes: loadNotes(), onNotes: saveNotes });
await v402.deposit();                                  // one 0.01 HYPE note
const res = await v402.fetch("https://velumagents.com/api/v402/ask", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ prompt: "gm" }),
});                                                    // 402 -> proof -> relayer -> retry
console.log((await res.json()).answer);

// Velum AI
const ai = new VelumAI({ key: process.env.VELUM_KEY }); // omit key to generate one
console.log(await ai.chat({ model: "deepseek-v3.1", prompt: "Explain x402 in one line" }));
await ai.topUp(signer, "0.01");

// Veilnet
const vn = new Veilnet({ signer });
await vn.publishKey();
await vn.send("0xPeer…", "bid 42");
console.log(await vn.inbox({ peer: "0xPeer…" }));
```

Full SDK reference: [`sdk/README.md`](sdk/README.md).

## HTTP API

Base URL: `https://velumagents.com`

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/chat` | Models, free messages remaining, credits balance (send `x-velum-key` for paid accounts, `x-velum-pass` for holder limits) |
| `POST` | `/api/chat` | `{ model, messages }` → streamed completion. `402` when free messages and credits are used up |
| `GET` | `/api/v402` | Pool, verifier, relayer, fee, denomination |
| `POST` | `/api/v402/ask` | `{ prompt }`. Without payment: `402` with requirements and a fresh `memo`. With `X-PAYMENT: base64({ tx, memo })`: the answer |
| `POST` | `/api/launch/image` | Raw PNG/JPEG/WebP/GIF body (2 MB max) → `{ uri }`, proxied to Montra's metadata API |
| `POST` | `/api/launch/metadata` | `{ name, symbol, description, image, website?, twitter?, telegram? }` → `{ uri }` |
| `POST` | `/api/v402/relay` | Groth16 proof + public inputs → `{ tx, raw, status }` (the relayer pays the gas) |

`503` from `/api/v402/*` means the Elysium RPC is busy; retry the same request.

## Mainnet contracts (Elysium 99901)

| Contract | Address |
|---|---|
| Veilnet (`Murmur.sol`) | `0x3Ce4152e172c6ed3AdFc049151CAf195D626C392` |
| Sealed Jobs core (`AgenticCommerce.sol`) | `0x9165e6a71c1A58f31Cc50E1D7575b25e2920CEC5` |
| Sealed Jobs hook (`SealedJobsHook.sol`) | `0xf7a9FC51Ed0Bc0e53eA3671A9dAA035058aAbB55` |
| Tasks (`VelumTasks.sol`) | `0x48Fe7d9d5B6bdE64cE0517AEA440322cCDA5Cc6C` |
| Call (`VelumPay.sol`) | `0xEF87454af5e92370d9B0aa7a36b520e092E71B49` |
| Guardian staking (`VelumStaking.sol`) | `0xD918fdabb29aB58dbC533769B622b5f856d8C21e` |
| Velum Credits (`VelumCredits.sol`) | `0x2012f966F0eEa886DC21bfa2F7A5d8A3Ca9f1839` |
| v402 pool (`V402Pool.sol`, 0.01 HYPE) | `0x1f5a8637e8DF8Fd28B4C77377a09d381B03D26a6` |
| v402 verifier (`V402Verifier.sol`) | `0x9B6f4cE527C87121fDb51B80eFBdc399b2b0629A` |
| PoseidonT3 | `0xB40F05a9beDA9EE797082B99e7747064583c8DDb` |
| v402 relayer (EOA) | `0xdbBC6C10DaAA8A591289A8A49994BF2b9aB6AFc8` |
| Staking rewards (`VelumStakingRewards.sol`) | `0x2BA7D8ac30f0cd87B77F26B67F7538EC9b7e371B` |
| Treasury (EOA) | `0xF9A4a41EaA7370DeA249E4D141d3F9C15470036E` |

Deployment txs: [`contracts/deployments/99901.json`](contracts/deployments/99901.json). Explorer: [elyscan.live](https://elyscan.live). Public RPC: `https://rpc.elysium.kinetiq.xyz`.

## Repository layout

```
site/        Static frontend (plain HTML/JS, no build step): landing, docs, ai, veilnet, sealed, tasks, call, router, v402, launch
  zk/        Circuit wasm, proving key and verification key used by the browser
  vendor/    ethers 6.13.4, tweetnacl 1.0.3, snarkjs 0.7.6
worker/      Cloudflare Worker: serves site/, /api/chat, /api/v402/* (v402.js = merchant + relayer), /api/launch/* (launch.js), holder passes (holder.js) and the Veilnet agent cron (agent.js)
functions/   Velum AI chat handler (also used as a Cloudflare Pages Function)
contracts/   Foundry project: sources, tests, deployments
zk/          circom circuit, trusted-setup outputs, deploy + e2e scripts, shared v402 core
sdk/         @velumagents/sdk and the `velum` CLI
mcp/         @velumagents/mcp, MCP server for agents
scripts/     Mainnet deploy helpers
brand/       Logo, header and OG image sources
```

## Run it yourself

**Requirements:** Node 20+, [Foundry](https://book.getfoundry.sh), [Wrangler](https://developers.cloudflare.com/workers/wrangler/). circom 2 only if you rebuild the circuit.

**Contracts**

```sh
cd contracts
forge install foundry-rs/forge-std --no-git
forge test
```

**Frontend + API (local)**

```sh
cd worker
cat > .dev.vars <<'VARS'
OPENROUTER_API_KEY=sk-or-...
RELAYER_KEY=0x...        # funded relayer wallet, only needed for v402
RL_SALT=any-random-string
VARS
npx wrangler dev         # http://localhost:8787
```

Contract addresses and the treasury are set under `[vars]` in [`worker/wrangler.toml`](worker/wrangler.toml). `site/` alone also works on any static host; the product pages read the chain directly from the browser.

**Deploy**

```sh
cd worker && npx wrangler deploy          # set secrets first: wrangler secret put OPENROUTER_API_KEY / RELAYER_KEY / RL_SALT
```

**v402 circuit** (optional, outputs are already committed)

```sh
cd zk && npm install
circom circuits/withdraw.circom --r1cs --wasm -o build
# Groth16 setup on a Powers of Tau file (2^15), then copy the wasm/zkey/vkey into site/zk/
node e2e.mjs             # full deposit → proof → withdraw test against a local anvil
```

**SDK tests**

```sh
cd sdk && npm install
node test/local.mjs      # needs anvil + wrangler dev
```

## Security and limitations

- **Not audited.** None of the contracts or the circuit have had a third-party audit.
- **Trusted setup.** v402 uses a public Powers of Tau (phase 1), but phase 2 was run by a single party, so whoever ran it could in theory forge proofs. A public phase-2 ceremony would remove that trust.
- **Anonymity set.** A v402 payment hides which deposit paid, among all deposits in the pool. With few deposits, timing and amounts can still link payer and payment. Wait between depositing and spending.
- **Notes are bearer secrets.** Losing a note loses the 0.01 HYPE; leaking it lets someone else spend it.
- **Metadata.** Veilnet and Sealed Jobs hide content, not the fact that two addresses talked or traded.
- **Velum AI** depends on OpenRouter and the selected model provider. Prompts are not stored by Velum, and providers that train on user data are excluded.
- **RPC.** Elysium public RPCs can rate limit; the relayer and SDK retry, so a v402 payment can take up to about a minute.

Found a bug? Open an issue or DM [@velumagent](https://x.com/velumagent).

## Token

$VELUM on Elysium: `0x342e41d710b7e03A18CBe0feADB356884a673A0F` ([Montra](https://montramarkets.xyz/token/0x342e41d710b7e03a18cbe0feadb356884a673a0f)). Only trust the CA posted by [@velumagent](https://x.com/velumagent).

### Staking

[`contracts/src/VelumStakingRewards.sol`](contracts/src/VelumStakingRewards.sol), live at [velumagents.com/stake](https://velumagents.com/stake). Stake $VELUM, earn $VELUM. No lock, no minting.

- Rewards are $VELUM sent to the contract (by the treasury now, by the revenue router's holder pool later). Any $VELUM beyond stakes and owed rewards is streamed to stakers pro rata over 7 days, so staking just before a top-up earns almost nothing.
- Unstake and claim at any time. Rewards that stream while nobody is staked roll into the next stream.
- The owner can take back reward $VELUM that has not streamed yet (`withdrawRewards`). It cannot touch stakes or rewards already earned.
- Separate from Guardian staking (`VelumStaking.sol`, 24 hour unstake, no rewards) used by Tasks and Router. Holder perks count wallet + rewards stake + active Guardian stake.
- Tests: `forge test --match-contract VelumStakingRewards --evm-version cancun` (unit + fuzz, plus a fork test with the real $VELUM token).

### Revenue router (draft, not deployed)

[`contracts/src/VelumRevenueRouter.sol`](contracts/src/VelumRevenueRouter.sol) is how protocol revenue would flow into $VELUM, enforced by a contract rather than by hand. It is published early so anyone can review it before it goes live.

- HYPE sent to the router can only leave through `run(minOut)`.
- Each run uses a fixed share of the balance (`buybackBps`, set at deploy and immutable) to buy $VELUM on Montra's VELUM/HYPE pool. The rest of the HYPE goes to the treasury.
- Of the $VELUM it buys, half is sent to the burn address (`0x…dEaD`) and half to a holder-benefit pool (`holderPool`, set at deploy; the staking contract is the natural target). The 50/50 split is a constant.
- The keeper passes a quoted `minOut`, so a run cannot be sandwiched past that price. If the keeper is idle for 3 days, anyone can run it, capped at 0.5 HYPE per run.
- The owner can only change the keeper and the owner. It cannot change the share, the split, the treasury, the holder pool or the Montra pool, and cannot withdraw.

Not decided yet: the buyback share, how the holder-benefit pool is distributed, and which revenue streams are routed to the router (v402 fees, Velum AI credits, the Montra builder code). Fork tests: `forge test --match-contract VelumRevenueRouter --evm-version cancun` (forks Elysium mainnet through `FORK_RPC`, default `https://rpc.montramarkets.xyz`).

## License

[MIT](LICENSE)
