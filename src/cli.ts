#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_POLICY, RowledgerError, makeLedger, parsePolicy, validateLedger,
  verifyLedger, type Policy, type VerifyResult,
} from "./core.js";
import { EXPLAIN } from "./explain.js";
import { runMcp } from "./mcp.js";

const HELP = `rowledger - deterministic before/after row ledger for agent data steps

Usage:
  rowledger snapshot <file...> [--key col[,col]] [--out ledger.json]
  rowledger verify --before ledger.json --after <file...> [--policy policy.json] [--json] [--out receipt.json]
  rowledger replay
  rowledger init [dir]
  rowledger explain [incident|ledger|policy]
  rowledger mcp

Verdicts: PASS exit 0, REVIEW exit 1, DENY or error exit 2.
Formats: .csv .tsv .jsonl .ndjson .json (array of objects).`;

function parseArgs(argv: string[]): { positional: string[]; flags: Map<string, string[]> } {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) {
        const k = a.slice(2, eq);
        flags.set(k, [...(flags.get(k) ?? []), a.slice(eq + 1)]);
      } else if (a === "--json") {
        flags.set("json", ["true"]);
      } else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) throw new RowledgerError(`flag ${a} needs a value`);
        // --after consumes following non-flag values too
        const values = [next];
        i++;
        if (a === "--after") {
          while (argv[i + 1] !== undefined && !(argv[i + 1] as string).startsWith("--")) { values.push(argv[i + 1] as string); i++; }
        }
        flags.set(a.slice(2), [...(flags.get(a.slice(2)) ?? []), ...values]);
      }
    } else positional.push(a);
  }
  return { positional, flags };
}

function one(flags: Map<string, string[]>, name: string): string | undefined {
  const v = flags.get(name);
  if (!v || v.length === 0) return undefined;
  if (v.length > 1) throw new RowledgerError(`flag --${name} given more than once`);
  return v[0];
}

function loadPolicy(path: string | undefined): Policy {
  if (!path) return { ...DEFAULT_POLICY };
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch { throw new RowledgerError(`cannot read policy file: ${path}`); }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new RowledgerError(`policy file is not valid JSON: ${path}`); }
  return parsePolicy(parsed);
}

export function printVerify(result: VerifyResult): string {
  const lines: string[] = [];
  for (const f of result.files) {
    lines.push(`${f.name}: ${f.beforeRows} -> ${f.afterRows} rows, removed ${f.counts.removed}, added ${f.counts.added}, changed ${f.counts.changed}`);
    if (f.removedKeys.length) lines.push(`  removed keys: ${f.removedKeys.join(", ")}${f.counts.removed > f.removedKeys.length ? ` (+${f.counts.removed - f.removedKeys.length} more)` : ""}`);
    if (f.addedKeys.length) lines.push(`  added keys: ${f.addedKeys.join(", ")}${f.counts.added > f.addedKeys.length ? ` (+${f.counts.added - f.addedKeys.length} more)` : ""}`);
    for (const c of f.changed) {
      lines.push(`  changed ${c.key}: ${c.changes.map((ch) => `${ch.column} ${ch.from} -> ${ch.to}`).join("; ")}`);
    }
    if (f.counts.changed > f.changed.length) lines.push(`  (+${f.counts.changed - f.changed.length} more changed rows)`);
  }
  for (const finding of result.findings) lines.push(`[${finding.level}] ${finding.message}`);
  lines.push(`Verdict: ${result.verdict}`);
  return lines.join("\n");
}

function cmdSnapshot(argv: string[]): number {
  const { positional, flags } = parseArgs(argv);
  const keyArg = one(flags, "key");
  const keyColumns = keyArg ? keyArg.split(",").map((s) => s.trim()).filter(Boolean) : null;
  if (keyArg && (!keyColumns || keyColumns.length === 0)) throw new RowledgerError("--key needs at least one column");
  const ledger = makeLedger(positional, keyColumns);
  const out = one(flags, "out") ?? "ledger.json";
  writeFileSync(out, JSON.stringify(ledger, null, 2) + "\n");
  for (const f of ledger.files) {
    console.log(`${f.name}: ${f.rowCount} rows, columns [${f.columns.join(", ")}]${f.duplicateKeys.length ? `, WARNING duplicate keys: ${f.duplicateKeys.join(", ")}` : ""}`);
  }
  console.log(`Ledger written to ${out} (hash ${ledger.ledgerHash.slice(0, 16)}...)`);
  return ledger.files.some((f) => f.duplicateKeys.length > 0) ? 1 : 0;
}

function cmdVerify(argv: string[]): number {
  const { positional, flags } = parseArgs(argv);
  if (positional.length > 0) throw new RowledgerError(`unexpected arguments: ${positional.join(" ")} (use --after <file...>)`);
  const beforePath = one(flags, "before");
  if (!beforePath) throw new RowledgerError("verify needs --before ledger.json");
  let ledgerText: string;
  try { ledgerText = readFileSync(beforePath, "utf8"); } catch { throw new RowledgerError(`cannot read ledger file: ${beforePath}`); }
  let parsed: unknown;
  try { parsed = JSON.parse(ledgerText); } catch { throw new RowledgerError(`ledger file is not valid JSON: ${beforePath}`); }
  const ledger = validateLedger(parsed);
  const policy = loadPolicy(one(flags, "policy"));
  const after = flags.get("after") ?? [];
  const result = verifyLedger(ledger, after, policy);
  const out = one(flags, "out");
  if (out) writeFileSync(out, JSON.stringify(result.receipt, null, 2) + "\n");
  if (flags.has("json")) console.log(JSON.stringify(result.receipt, null, 2));
  else console.log(printVerify(result));
  return result.exitCode;
}

export function replayData(): { before: string; dropped: string; clean: string; rareKeys: string[] } {
  const lines = ["id,sequence,label,score"];
  const rareKeys: string[] = [];
  for (let i = 1; i <= 200; i++) {
    const rare = i % 25 === 0;
    const id = `row-${String(i).padStart(3, "0")}`;
    if (rare) rareKeys.push(id);
    lines.push(`${id},SEQ${1000 + i},${rare ? "rare" : "common"},${(i % 10) / 10}`);
  }
  const before = lines.join("\n") + "\n";
  const dropped = lines.filter((l) => !l.includes(",rare,")).join("\n") + "\n";
  const clean = lines.map((l, idx) => idx === 0 ? l + ",score_band" : l + (Number(l.split(",")[3]) >= 0.5 ? ",high" : ",low")).join("\n") + "\n";
  return { before, dropped, clean, rareKeys };
}

function cmdReplay(): number {
  const dir = join(process.cwd(), ".rowledger-replay");
  mkdirSync(dir, { recursive: true });
  const { before, dropped, clean, rareKeys } = replayData();
  writeFileSync(join(dir, "train.csv"), before);
  const ledger = makeLedger([join(dir, "train.csv")], ["id"]);
  writeFileSync(join(dir, "ledger.json"), JSON.stringify(ledger, null, 2) + "\n");
  console.log("Replay: 200 training rows, 8 rare-class rows (every 25th).");
  console.log("Agent step reports: \"cleaned the dataset, all rows kept.\"");
  writeFileSync(join(dir, "train.csv"), dropped);
  const denied = verifyLedger(ledger, [join(dir, "train.csv")], { ...DEFAULT_POLICY });
  console.log(printVerify(denied));
  console.log(`Removed rare-class keys named: ${rareKeys.join(", ")}`);
  console.log("");
  console.log("Clean transform: same rows plus a derived score_band column, policy allows added columns.");
  writeFileSync(join(dir, "train.csv"), clean);
  const passed = verifyLedger(ledger, [join(dir, "train.csv")], { ...DEFAULT_POLICY, allowColumnsAdded: true });
  console.log(printVerify(passed));
  const ok = denied.verdict === "DENY" && passed.verdict === "PASS";
  console.log(ok ? "Replay calibration: OK (silent drop DENIED, clean transform PASS)" : "Replay calibration: FAILED");
  return ok ? 0 : 2;
}

function cmdInit(argv: string[]): number {
  const dir = argv[0] ?? "rowledger-example";
  if (existsSync(join(dir, "before.csv"))) throw new RowledgerError(`${dir}/before.csv already exists; refusing to overwrite`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "before.csv"), "id,label,score\nr1,common,0.9\nr2,rare,0.4\nr3,common,0.7\nr4,rare,0.6\n");
  writeFileSync(join(dir, "after.csv"), "id,label,score\nr1,common,0.9\nr3,common,0.7\nr4,rare,0.6\n");
  writeFileSync(join(dir, "policy.json"), JSON.stringify({ maxRemoved: 0, protectedColumns: ["label"], allowColumnsAdded: true, nullRateJumpThreshold: 0.1 }, null, 2) + "\n");
  writeFileSync(join(dir, "README.md"), [
    "# rowledger example",
    "",
    "after.csv is missing r2 (a rare row). From the rowledger repo root:",
    "",
    "    node dist/cli.js snapshot " + dir + "/before.csv --key id --out " + dir + "/ledger.json",
    "    cp " + dir + "/after.csv " + dir + "/before.csv",
    "    node dist/cli.js verify --before " + dir + "/ledger.json --after " + dir + "/before.csv --policy " + dir + "/policy.json",
    "",
    "Expected: DENY, exit 2, removed key r2 named.",
    "",
  ].join("\n"));
  console.log(`Example written to ${dir}/ (before.csv, after.csv missing r2, policy.json)`);
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case "snapshot": return cmdSnapshot(rest);
      case "verify": return cmdVerify(rest);
      case "replay": return cmdReplay();
      case "init": return cmdInit(rest);
      case "explain": {
        const topic = rest[0] ?? "incident";
        const text = EXPLAIN[topic];
        if (!text) throw new RowledgerError(`unknown explain topic "${topic}" (use incident, ledger or policy)`);
        console.log(text);
        return 0;
      }
      case "mcp": await runMcp(); return 0;
      case undefined: case "help": case "--help": case "-h": console.log(HELP); return 0;
      default: console.error(`unknown command: ${cmd}\n\n${HELP}`); return 2;
    }
  } catch (err) {
    if (err instanceof RowledgerError) { console.error(`error: ${err.message}`); return 2; }
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
