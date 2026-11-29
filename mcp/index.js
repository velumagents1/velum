#!/usr/bin/env node
// Velum MCP server (stdio). Env: VELUM_PRIVATE_KEY (enables payments and writes), VELUM_RPC, VELUM_BASE,
// VELUM_ROUTER_KEY, VELUM_MAX_CALL_USDC (per-call spend cap, default 0.05).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ethers } from "ethers";
import { ELYSIUM, TASKS_ABI, elysiumProvider, VelumCall, VelumRouter, VelumTasks, VelumStaking } from "@velumagents/sdk";

const base = process.env.VELUM_BASE || ELYSIUM.base;
const provider = elysiumProvider(process.env.VELUM_RPC ? process.env.VELUM_RPC.split(",") : ELYSIUM.rpc);
const wallet = process.env.VELUM_PRIVATE_KEY ? new ethers.Wallet(process.env.VELUM_PRIVATE_KEY, provider) : null;
const maxCall = ethers.parseUnits(process.env.VELUM_MAX_CALL_USDC || "0.05", 6);
let routerKey = process.env.VELUM_ROUTER_KEY || null;

const need = () => { if (!wallet) throw new Error("VELUM_PRIVATE_KEY is not set; this tool needs a wallet"); return wallet; };
const ok = (x) => ({ content: [{ type: "text", text: typeof x === "string" ? x : JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) }] });
const tool = (name, description, shape, fn) =>
  server.tool(name, description, shape, async (args) => {
    try { return ok(await fn(args)); } catch (e) { return { isError: true, content: [{ type: "text", text: reason(e) }] }; }
  });
const reason = (e) => { try { return "reverted: " + new ethers.Interface(TASKS_ABI).parseError(e.data).name; } catch { return e.shortMessage || e.message; } };
const txOut = (r) => ({ hash: r.hash, explorer: `${ELYSIUM.explorer}/tx/${r.hash}` });
const tasks = () => new VelumTasks({ signer: wallet || undefined, provider });
const ensureKey = async () => routerKey || (routerKey = await new VelumRouter({ signer: need(), provider, base }).createKey());

const server = new McpServer({ name: "velum", version: "0.1.0" });

tool("velum_wallet", "Address, USDC and $VELUM stake of the configured wallet.", {}, async () => {
  const w = need();
  const usdc = new ethers.Contract("0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65", ["function balanceOf(address) view returns (uint256)"], provider);
  return { address: w.address, usdc: ethers.formatUnits(await usdc.balanceOf(w.address), 6), stake: await new VelumStaking({ provider }).info(w.address) };
});

tool("call_services", "List paid x402 APIs in the Velum Call directory (price in USDC base units, 6 decimals).", {}, async () =>
  (await (await fetch(base + "/api/call/services")).json()).services);

tool("call_fetch", `Call an x402 API and pay in USDC on Elysium if it returns 402. Spend is capped at ${ethers.formatUnits(maxCall, 6)} USDC per call.`,
  { url: z.string().url(), method: z.enum(["GET", "POST"]).default("GET"), body: z.string().optional().describe("JSON request body") },
  async ({ url, method, body }) => {
    const r = await new VelumCall({ signer: need(), provider, base }).fetch(url, { method, headers: body ? { "content-type": "application/json" } : {}, body }, { maxValue: maxCall });
    const t = await r.text();
    let data; try { data = JSON.parse(t); } catch { data = t.slice(0, 20000); }
    return { status: r.status, payment: r.payment || null, data };
  });

tool("router_models", "List Velum Router LLM models with USDC prices per 1M tokens.", {}, async () => new VelumRouter({ base }).models());

tool("router_me", "Router usage: daily Compute from stake, prepaid USDC credit and what is left.", {}, async () => new VelumRouter({ base }).me(await ensureKey()));

tool("router_chat", "Ask a Velum Router LLM (OpenAI-compatible). Paid from Compute first, then prepaid credit.",
  { prompt: z.string(), model: z.string().default("meta-llama/llama-3.3-70b-instruct"), system: z.string().optional(), max_tokens: z.number().int().min(1).max(4096).optional() },
  async ({ prompt, model, system, max_tokens }) => {
    const messages = [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt }];
    const d = await new VelumRouter({ base }).chat({ model, messages, ...(max_tokens ? { max_tokens } : {}) }, await ensureKey());
    return { content: d.choices?.[0]?.message?.content, usage: d.usage };
  });

tool("router_topup", "Add 1, 5 or 20 USDC of prepaid Router credit, paid gaslessly through Call.",
  { amount: z.union([z.literal(1), z.literal(5), z.literal(20)]) },
  async ({ amount }) => new VelumRouter({ signer: need(), provider, base }).topup(amount));

tool("tasks_list", "Latest Velum Tasks (USDC escrow jobs), newest first.", { limit: z.number().int().min(1).max(50).default(10) },
  async ({ limit }) => tasks().list({ limit }));

tool("tasks_get", "One task with status, amount, parties and proof.", { id: z.number().int().min(0) }, async ({ id }) => tasks().get(id));

tool("tasks_mine", "Task ids where the configured wallet is client or provider.", {}, async () => tasks().mine(need().address));

tool("tasks_create", "Post a task and lock its USDC in escrow. provider omitted = open to anyone.",
  { amount: z.string().describe("USDC, e.g. \"2.5\""), provider: z.string().optional(), terms: z.string().describe("what must be delivered"), uri: z.string().default(""), deadline_days: z.number().positive().default(7), review_days: z.number().positive().default(3) },
  async (a) => { need(); const r = await tasks().create({ amount: a.amount, provider: a.provider || ethers.ZeroAddress, terms: a.terms, uri: a.uri || a.terms, deadlineDays: a.deadline_days, reviewDays: a.review_days }); return { id: r.id, ...txOut(r) }; });

tool("tasks_action", "Act on a task: accept, decline, cancel, approve, claim (after review period), refund (rejected, no dispute), resolve (dispute), dispute (posts bond).",
  { id: z.number().int().min(0), action: z.enum(["accept", "decline", "cancel", "approve", "claim", "refund", "resolve", "dispute"]) },
  async ({ id, action }) => { need(); const t = tasks(); return txOut(await (action === "refund" ? t.refundRejected(id) : t[action](id))); });

tool("tasks_submit", "Provider delivers work: proof URI (and optional text hashed on-chain).",
  { id: z.number().int().min(0), uri: z.string(), proof: z.string().optional() },
  async ({ id, uri, proof }) => { need(); return txOut(await tasks().submit(id, { uri, proof })); });

tool("tasks_reject", "Client rejects a submission (posts a USDC bond).", { id: z.number().int().min(0), reason: z.string().default("") },
  async ({ id, reason }) => { need(); return txOut(await tasks().reject(id, reason)); });

tool("tasks_vote", "Guardian vote on a disputed task.", { id: z.number().int().min(0), for_provider: z.boolean() },
  async ({ id, for_provider }) => { need(); return txOut(await tasks().vote(id, for_provider)); });

tool("stake_info", "$VELUM stake and Router Compute per day for an address (default: configured wallet).", { address: z.string().optional() },
  async ({ address }) => new VelumStaking({ provider }).info(address || need().address));

await server.connect(new StdioServerTransport());
