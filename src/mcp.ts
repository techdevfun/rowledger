import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import {
  DEFAULT_POLICY, RowledgerError, makeLedger, parsePolicy, validateLedger, verifyLedger,
} from "./core.js";
import { EXPLAIN } from "./explain.js";

const TOOLS = [
  {
    name: "snapshot",
    description: "Snapshot data files (csv/tsv/jsonl/json) into a rowledger ledger JSON file before an agent step. Returns per-file row counts and the ledger hash.",
    inputSchema: {
      type: "object",
      properties: {
        files: { type: "array", items: { type: "string" }, description: "Paths to data files" },
        key: { type: "array", items: { type: "string" }, description: "Key columns (optional; omit for full-row hash mode)" },
        out: { type: "string", description: "Ledger output path (default ledger.json)" },
      },
      required: ["files"],
    },
  },
  {
    name: "verify",
    description: "Verify after-files against a ledger and policy. Returns verdict PASS/REVIEW/DENY with removed/added/changed counts and findings. DENY means rows were removed, a protected column changed, a column was removed, or keys duplicated.",
    inputSchema: {
      type: "object",
      properties: {
        before: { type: "string", description: "Ledger JSON path from snapshot" },
        after: { type: "array", items: { type: "string" }, description: "Paths to after files (same base names as snapshot)" },
        policy: { type: "object", description: "Policy object: maxRemoved, maxChanged, maxAdded, allowColumnsAdded, protectedColumns, nullRateJumpThreshold, ignoreColumns" },
      },
      required: ["before", "after"],
    },
  },
  {
    name: "explain",
    description: "Explain the incident behind rowledger, the ledger format, or policy/verdict semantics, with sources and checked date.",
    inputSchema: {
      type: "object",
      properties: { topic: { type: "string", enum: ["incident", "ledger", "policy"] } },
    },
  },
];

function callTool(name: string, args: Record<string, unknown>): unknown {
  if (name === "snapshot") {
    const files = args.files;
    if (!Array.isArray(files) || files.some((f) => typeof f !== "string")) throw new RowledgerError("snapshot.files must be an array of paths");
    const key = args.key === undefined ? null : args.key;
    if (key !== null && (!Array.isArray(key) || key.some((k) => typeof k !== "string") || key.length === 0)) {
      throw new RowledgerError("snapshot.key must be a non-empty array of column names");
    }
    const ledger = makeLedger(files as string[], key as string[] | null);
    const out = typeof args.out === "string" ? args.out : "ledger.json";
    writeFileSync(out, JSON.stringify(ledger, null, 2) + "\n");
    return { out, ledgerHash: ledger.ledgerHash, files: ledger.files.map((f) => ({ name: f.name, rowCount: f.rowCount, columns: f.columns, duplicateKeys: f.duplicateKeys })) };
  }
  if (name === "verify") {
    if (typeof args.before !== "string") throw new RowledgerError("verify.before must be a ledger path");
    if (!Array.isArray(args.after) || args.after.some((f) => typeof f !== "string")) throw new RowledgerError("verify.after must be an array of paths");
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(args.before, "utf8")); } catch { throw new RowledgerError(`cannot read ledger file: ${args.before}`); }
    const ledger = validateLedger(parsed);
    const policy = args.policy === undefined ? { ...DEFAULT_POLICY } : parsePolicy(args.policy);
    const result = verifyLedger(ledger, args.after as string[], policy);
    return { verdict: result.verdict, exitCode: result.exitCode, totals: result.totals, findings: result.findings, receipt: result.receipt };
  }
  if (name === "explain") {
    const topic = typeof args.topic === "string" ? args.topic : "incident";
    const text = EXPLAIN[topic];
    if (!text) throw new RowledgerError(`unknown explain topic "${topic}"`);
    return { topic, text };
  }
  throw new RowledgerError(`unknown tool: ${name}`);
}

export function handleMessage(msg: Record<string, unknown>): Record<string, unknown> | null {
  const id = msg.id ?? null;
  const method = msg.method;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (typeof method !== "string") return fail(-32600, "invalid request: method missing");
  if (method.startsWith("notifications/")) return null;
  try {
    if (method === "initialize") {
      const params = (msg.params ?? {}) as Record<string, unknown>;
      return reply({
        protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "rowledger", version: "0.1.0" },
      });
    }
    if (method === "ping") return reply({});
    if (method === "tools/list") return reply({ tools: TOOLS });
    if (method === "tools/call") {
      const params = (msg.params ?? {}) as Record<string, unknown>;
      if (typeof params.name !== "string") return fail(-32602, "tools/call needs params.name");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = callTool(params.name, args);
        return reply({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }], isError: false });
      } catch (err) {
        return reply({ content: [{ type: "text", text: `error: ${err instanceof Error ? err.message : String(err)}` }], isError: true });
      }
    }
    return fail(-32601, `method not found: ${method}`);
  } catch (err) {
    return fail(-32603, err instanceof Error ? err.message : String(err));
  }
}

export async function runMcp(): Promise<void> {
  const rl = createInterface({ input: process.stdin, terminal: false });
  for await (const line of rl) {
    if (line.trim() === "") continue;
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(line) as Record<string, unknown>; }
    catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }) + "\n");
      continue;
    }
    const out = handleMessage(msg);
    if (out) process.stdout.write(JSON.stringify(out) + "\n");
  }
}
