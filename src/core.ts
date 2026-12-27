import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";

export type Value = string | number | boolean | null | Value[] | { [k: string]: Value };
export type Row = Record<string, Value>;
export type Format = "csv" | "tsv" | "jsonl" | "json";

export class RowledgerError extends Error {}

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Canonical serialization. Rules (documented in README):
 * null -> "null:" ; boolean -> "bool:true|false" ;
 * number -> "num:" + String(n), so 1 and 1.0 are identical, -0 is 0 ;
 * string -> "str:" + value, so "1" differs from 1 ;
 * array/object -> stable JSON with sorted keys, values canonicalized.
 * CSV/TSV fields are strings; an empty field is null. */
export function canonical(v: Value): string {
  if (v === null) return "null:";
  if (typeof v === "boolean") return `bool:${v}`;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new RowledgerError(`non-finite number value: ${v}`);
    return `num:${Object.is(v, -0) ? 0 : v}`;
  }
  if (typeof v === "string") return `str:${v}`;
  if (Array.isArray(v)) return `arr:[${v.map(canonical).join(",")}]`;
  const keys = Object.keys(v).sort();
  return `obj:{${keys.map((k) => `${JSON.stringify(k)}=${canonical(v[k] as Value)}`).join(",")}}`;
}

export function display(v: Value): string {
  if (v === null) return "null";
  if (typeof v === "string") return v.length > 60 ? v.slice(0, 57) + "..." : v;
  return JSON.stringify(v);
}

export function detectFormat(path: string): Format {
  const ext = extname(path).toLowerCase();
  if (ext === ".csv") return "csv";
  if (ext === ".tsv" || ext === ".tab") return "tsv";
  if (ext === ".jsonl" || ext === ".ndjson") return "jsonl";
  if (ext === ".json") return "json";
  throw new RowledgerError(`unsupported file extension for ${path} (use .csv, .tsv, .jsonl, .ndjson or .json)`);
}

/** RFC 4180 delimited parser: quoted fields, "" escapes, embedded
 * commas, quotes and newlines, CRLF or LF. A quote inside an unquoted
 * field, text after a closing quote, or an unterminated quote is an
 * error, never a guess. */
export function parseDelimited(text: string, delim: string, label: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = 0;
  let state: "start" | "unquoted" | "quoted" | "afterQuote" = "start";
  const pushField = () => { row.push(field); field = ""; state = "start"; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  while (i < text.length) {
    const ch = text[i] as string;
    if (state === "quoted") {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        state = "afterQuote"; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (state === "afterQuote") {
      if (ch === delim) { pushField(); i++; continue; }
      if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        pushRow(); i++; continue;
      }
      throw new RowledgerError(`${label}: unexpected character after closing quote at offset ${i}`);
    }
    if (ch === '"') {
      if (state === "unquoted") throw new RowledgerError(`${label}: quote inside unquoted field at offset ${i}`);
      state = "quoted"; i++; continue;
    }
    if (ch === delim) { pushField(); i++; continue; }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      pushRow(); i++; continue;
    }
    field += ch; state = "unquoted"; i++;
  }
  if (state === "quoted") throw new RowledgerError(`${label}: unterminated quoted field`);
  if (field.length > 0 || row.length > 0 || state === "afterQuote") pushRow();
  return rows;
}

export interface Table { columns: string[]; rows: Row[]; }

function rowsFromDelimited(text: string, delim: string, label: string): Table {
  const grid = parseDelimited(text.replace(/^\uFEFF/, ""), delim, label);
  const nonEmpty = grid.filter((r, idx) => !(r.length === 1 && r[0] === "" && idx === grid.length - 1));
  if (nonEmpty.length === 0) throw new RowledgerError(`${label}: empty file, no header row`);
  const columns = nonEmpty[0] as string[];
  if (columns.some((c) => c === "")) throw new RowledgerError(`${label}: header contains an empty column name`);
  if (new Set(columns).size !== columns.length) throw new RowledgerError(`${label}: duplicate column names in header`);
  const rows: Row[] = [];
  for (let r = 1; r < nonEmpty.length; r++) {
    const cells = nonEmpty[r] as string[];
    if (cells.length !== columns.length) {
      throw new RowledgerError(`${label}: row ${r + 1} has ${cells.length} fields, header has ${columns.length}`);
    }
    const row: Row = {};
    columns.forEach((c, idx) => { const v = cells[idx] as string; row[c] = v === "" ? null : v; });
    rows.push(row);
  }
  return { columns, rows };
}

function asRow(v: unknown, label: string): Row {
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    throw new RowledgerError(`${label}: each row must be a JSON object`);
  }
  return v as Row;
}

export function parseTable(text: string, format: Format, label: string): Table {
  if (format === "csv") return rowsFromDelimited(text, ",", label);
  if (format === "tsv") return rowsFromDelimited(text, "\t", label);
  if (format === "jsonl") {
    const rows: Row[] = [];
    const columns: string[] = [];
    text.split(/\r?\n/).forEach((line, idx) => {
      if (line.trim() === "") return;
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { throw new RowledgerError(`${label}: invalid JSON on line ${idx + 1}`); }
      const row = asRow(parsed, `${label} line ${idx + 1}`);
      for (const k of Object.keys(row)) if (!columns.includes(k)) columns.push(k);
      rows.push(row);
    });
    if (rows.length === 0) throw new RowledgerError(`${label}: no rows found`);
    return { columns, rows };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new RowledgerError(`${label}: invalid JSON`); }
  if (!Array.isArray(parsed)) throw new RowledgerError(`${label}: JSON input must be an array of objects`);
  if (parsed.length === 0) throw new RowledgerError(`${label}: JSON array is empty, schema unknown`);
  const columns: string[] = [];
  const rows = parsed.map((v, idx) => {
    const row = asRow(v, `${label} element ${idx}`);
    for (const k of Object.keys(row)) if (!columns.includes(k)) columns.push(k);
    return row;
  });
  return { columns, rows };
}

export interface ColumnStats {
  nullCount: number; nullRate: number; distinct: number;
  types: string[];
  numeric?: { count: number; min: number; max: number; mean: number };
}

export function columnStats(columns: string[], rows: Row[]): Record<string, ColumnStats> {
  const out: Record<string, ColumnStats> = {};
  for (const col of columns) {
    let nullCount = 0;
    const distinct = new Set<string>();
    const types = new Set<string>();
    let numCount = 0, min = Infinity, max = -Infinity, sum = 0;
    for (const row of rows) {
      const v = row[col] === undefined ? null : (row[col] as Value);
      if (v === null) { nullCount++; types.add("null"); continue; }
      distinct.add(canonical(v));
      types.add(Array.isArray(v) ? "array" : typeof v);
      const n = typeof v === "number" ? v : (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);
      if (Number.isFinite(n)) { numCount++; sum += n; if (n < min) min = n; if (n > max) max = n; }
    }
    const stats: ColumnStats = {
      nullCount,
      nullRate: rows.length === 0 ? 0 : nullCount / rows.length,
      distinct: distinct.size,
      types: [...types].sort(),
    };
    if (numCount > 0) stats.numeric = { count: numCount, min, max, mean: sum / numCount };
    out[col] = stats;
  }
  return out;
}

export interface FileLedger {
  name: string; format: Format; sha256: string; rowCount: number;
  columns: string[]; columnStats: Record<string, ColumnStats>;
  keyColumns: string[] | null;
  duplicateKeys: string[];
  /** keyed: keyString -> {key, hash, values}; unkeyed: hash -> {count, example} */
  keyed?: Record<string, { key: Value[]; hash: string; values: Row }>;
  unkeyed?: Record<string, { count: number; example: Row }>;
}

export interface Ledger {
  tool: "rowledger"; version: 1; createdFrom: string[];
  files: FileLedger[]; ledgerHash: string;
}

export function rowHash(row: Row, columns: string[]): string {
  return sha256(columns.map((c) => `${c}=${canonical(row[c] === undefined ? null : (row[c] as Value))}`).join("\n"));
}

export function keyString(row: Row, keyColumns: string[], label: string): { ks: string; key: Value[] } {
  const key: Value[] = [];
  for (const c of keyColumns) {
    const v = row[c] === undefined ? null : (row[c] as Value);
    if (v === null) throw new RowledgerError(`${label}: key column "${c}" has a null/missing value; keys must be present and non-null`);
    key.push(v);
  }
  return { ks: key.map(canonical).join("\u0001"), key };
}

export function snapshotTable(name: string, format: Format, raw: Buffer, table: Table, keyColumns: string[] | null): FileLedger {
  const fl: FileLedger = {
    name, format, sha256: sha256(raw), rowCount: table.rows.length,
    columns: table.columns, columnStats: columnStats(table.columns, table.rows),
    keyColumns, duplicateKeys: [],
  };
  if (keyColumns) {
    for (const c of keyColumns) {
      if (!table.columns.includes(c)) throw new RowledgerError(`${name}: key column "${c}" not in columns [${table.columns.join(", ")}]`);
    }
    fl.keyed = {};
    for (const row of table.rows) {
      const { ks, key } = keyString(row, keyColumns, name);
      if (fl.keyed[ks]) { fl.duplicateKeys.push(key.map(display).join("|")); continue; }
      fl.keyed[ks] = { key, hash: rowHash(row, table.columns), values: row };
    }
    fl.duplicateKeys.sort();
  } else {
    fl.unkeyed = {};
    for (const row of table.rows) {
      const h = rowHash(row, table.columns);
      const entry = fl.unkeyed[h];
      if (entry) entry.count++;
      else fl.unkeyed[h] = { count: 1, example: row };
    }
  }
  return fl;
}

export function readTableFile(path: string): { name: string; format: Format; raw: Buffer; table: Table } {
  let raw: Buffer;
  try { raw = readFileSync(path); } catch { throw new RowledgerError(`cannot read file: ${path}`); }
  const format = detectFormat(path);
  const table = parseTable(raw.toString("utf8"), format, basename(path));
  return { name: basename(path), format, raw, table };
}

export function makeLedger(paths: string[], keyColumns: string[] | null): Ledger {
  if (paths.length === 0) throw new RowledgerError("snapshot needs at least one file");
  const names = paths.map((p) => basename(p));
  if (new Set(names).size !== names.length) throw new RowledgerError("snapshot files must have distinct base names");
  const files = paths.map((p) => {
    const f = readTableFile(p);
    return snapshotTable(f.name, f.format, f.raw, f.table, keyColumns);
  }).sort((a, b) => a.name.localeCompare(b.name));
  const ledger: Ledger = { tool: "rowledger", version: 1, createdFrom: names.sort(), files, ledgerHash: "" };
  ledger.ledgerHash = sha256(stableStringify({ ...ledger, ledgerHash: undefined }));
  return ledger;
}

export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const obj = v as Record<string, unknown>;
  return `{${Object.keys(obj).sort().filter((k) => obj[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

export function validateLedger(v: unknown): Ledger {
  const l = v as Ledger;
  if (!l || typeof l !== "object" || l.tool !== "rowledger" || l.version !== 1 || !Array.isArray(l.files) || l.files.length === 0) {
    throw new RowledgerError("ledger file is not a rowledger v1 ledger (run snapshot first)");
  }
  for (const f of l.files) {
    if (!f.name || !Array.isArray(f.columns) || typeof f.rowCount !== "number" || (!f.keyed && !f.unkeyed)) {
      throw new RowledgerError(`ledger entry for ${f.name ?? "?"} is malformed`);
    }
  }
  const expected = sha256(stableStringify({ ...l, ledgerHash: undefined }));
  if (l.ledgerHash !== expected) throw new RowledgerError("ledger hash mismatch: ledger was modified after snapshot; re-run snapshot");
  return l;
}

export interface Policy {
  maxRemoved: number; maxChanged: number | null; maxAdded: number | null;
  allowColumnsAdded: boolean; protectedColumns: string[];
  nullRateJumpThreshold: number; ignoreColumns: string[];
}

export const DEFAULT_POLICY: Policy = {
  maxRemoved: 0, maxChanged: null, maxAdded: null,
  allowColumnsAdded: false, protectedColumns: [],
  nullRateJumpThreshold: 0.1, ignoreColumns: [],
};

export function parsePolicy(v: unknown): Policy {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new RowledgerError("policy must be a JSON object");
  const p: Policy = { ...DEFAULT_POLICY };
  const allowed = new Set(Object.keys(DEFAULT_POLICY));
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (!allowed.has(k)) throw new RowledgerError(`policy: unknown field "${k}" (allowed: ${[...allowed].join(", ")})`);
    if (k === "maxRemoved" || k === "maxChanged" || k === "maxAdded") {
      if (val !== null && (typeof val !== "number" || !Number.isInteger(val) || val < 0)) {
        throw new RowledgerError(`policy: ${k} must be a non-negative integer or null`);
      }
      (p as unknown as Record<string, unknown>)[k] = val;
    } else if (k === "allowColumnsAdded") {
      if (typeof val !== "boolean") throw new RowledgerError("policy: allowColumnsAdded must be true or false");
      p.allowColumnsAdded = val;
    } else if (k === "protectedColumns" || k === "ignoreColumns") {
      if (!Array.isArray(val) || val.some((x) => typeof x !== "string")) throw new RowledgerError(`policy: ${k} must be an array of column names`);
      p[k] = val as string[];
    } else if (k === "nullRateJumpThreshold") {
      if (typeof val !== "number" || val < 0 || val > 1) throw new RowledgerError("policy: nullRateJumpThreshold must be a number between 0 and 1");
      p.nullRateJumpThreshold = val;
    }
  }
  return p;
}

export type Verdict = "PASS" | "REVIEW" | "DENY";
export interface Finding { level: "deny" | "review" | "info"; message: string; }
export interface FileDiff {
  name: string; beforeRows: number; afterRows: number;
  removedKeys: string[]; addedKeys: string[];
  changed: { key: string; changes: { column: string; from: string; to: string }[] }[];
  counts: { removed: number; added: number; changed: number };
  columnsAdded: string[]; columnsRemoved: string[];
  duplicateKeysAfter: string[];
  findings: Finding[];
}
export interface VerifyResult {
  verdict: Verdict; exitCode: 0 | 1 | 2;
  files: FileDiff[]; findings: Finding[];
  totals: { removed: number; added: number; changed: number };
  receipt: Record<string, unknown>;
}

const LIST_CAP = 20;

export function verifyLedger(ledger: Ledger, afterPaths: string[], policy: Policy): VerifyResult {
  if (afterPaths.length === 0) throw new RowledgerError("verify needs at least one --after file");
  const afterByName = new Map<string, ReturnType<typeof readTableFile>>();
  for (const p of afterPaths) {
    const f = readTableFile(p);
    if (afterByName.has(f.name)) throw new RowledgerError(`duplicate --after base name: ${f.name}`);
    afterByName.set(f.name, f);
  }
  if (policy.ignoreColumns.length > 0 && ledger.files.some((f) => !f.keyColumns)) {
    throw new RowledgerError("policy ignoreColumns requires a keyed ledger (snapshot with --key); unkeyed hashes cover every column");
  }
  const findings: Finding[] = [];
  const files: FileDiff[] = [];
  const totals = { removed: 0, added: 0, changed: 0 };
  const afterHashes: Record<string, string> = {};

  for (const before of ledger.files) {
    const after = afterByName.get(before.name);
    if (!after) {
      findings.push({ level: "deny", message: `${before.name}: file missing after the step (was ${before.rowCount} rows)` });
      totals.removed += before.rowCount;
      files.push({ name: before.name, beforeRows: before.rowCount, afterRows: 0, removedKeys: [], addedKeys: [], changed: [], counts: { removed: before.rowCount, added: 0, changed: 0 }, columnsAdded: [], columnsRemoved: before.columns, duplicateKeysAfter: [], findings: [] });
      continue;
    }
    afterByName.delete(before.name);
    afterHashes[before.name] = sha256(after.raw);
    const diff = diffFile(before, after.table, policy);
    files.push(diff);
    findings.push(...diff.findings);
    totals.removed += diff.counts.removed;
    totals.added += diff.counts.added;
    totals.changed += diff.counts.changed;
  }
  for (const extra of afterByName.values()) {
    findings.push({ level: "review", message: `${extra.name}: new file appeared after the step (${extra.table.rows.length} rows), not in ledger` });
    afterHashes[extra.name] = sha256(extra.raw);
  }

  if (totals.removed > policy.maxRemoved) {
    findings.push({ level: "deny", message: `removed rows ${totals.removed} exceeds policy maxRemoved ${policy.maxRemoved}` });
  } else if (totals.removed > 0) {
    findings.push({ level: "review", message: `removed rows ${totals.removed} within policy maxRemoved ${policy.maxRemoved}` });
  }
  if (policy.maxChanged !== null && totals.changed > policy.maxChanged) {
    findings.push({ level: "deny", message: `changed rows ${totals.changed} exceeds policy maxChanged ${policy.maxChanged}` });
  } else if (totals.changed > 0) {
    findings.push({ level: "review", message: `changed rows ${totals.changed}` });
  }
  if (policy.maxAdded !== null && totals.added > policy.maxAdded) {
    findings.push({ level: "deny", message: `added rows ${totals.added} exceeds policy maxAdded ${policy.maxAdded}` });
  } else if (totals.added > 0) {
    findings.push({ level: "review", message: `added rows ${totals.added}` });
  }

  const verdict: Verdict = findings.some((f) => f.level === "deny") ? "DENY"
    : findings.some((f) => f.level === "review") ? "REVIEW" : "PASS";
  const receipt: Record<string, unknown> = {
    tool: "rowledger", version: 1, verdict,
    ledgerHash: ledger.ledgerHash, afterFileHashes: afterHashes,
    policyHash: sha256(stableStringify(policy)), policy,
    totals,
    files: files.map((f) => ({ name: f.name, beforeRows: f.beforeRows, afterRows: f.afterRows, counts: f.counts, columnsAdded: f.columnsAdded, columnsRemoved: f.columnsRemoved, removedKeysSample: f.removedKeys.slice(0, LIST_CAP), addedKeysSample: f.addedKeys.slice(0, LIST_CAP) })),
    findings: findings.map((f) => `[${f.level}] ${f.message}`),
  };
  receipt.receiptHash = sha256(stableStringify(receipt));
  return { verdict, exitCode: verdict === "PASS" ? 0 : verdict === "REVIEW" ? 1 : 2, files, findings, totals, receipt };
}

function diffFile(before: FileLedger, after: Table, policy: Policy): FileDiff {
  const findings: Finding[] = [];
  const ignore = new Set(policy.ignoreColumns);
  const columnsAdded = after.columns.filter((c) => !before.columns.includes(c));
  const columnsRemoved = before.columns.filter((c) => !after.columns.includes(c) && !ignore.has(c));
  if (columnsRemoved.length > 0) findings.push({ level: "deny", message: `${before.name}: columns removed: ${columnsRemoved.join(", ")}` });
  if (columnsAdded.length > 0 && !policy.allowColumnsAdded) {
    findings.push({ level: "review", message: `${before.name}: columns added: ${columnsAdded.join(", ")} (policy allowColumnsAdded is false)` });
  } else if (columnsAdded.length > 0) {
    findings.push({ level: "info", message: `${before.name}: columns added (allowed by policy): ${columnsAdded.join(", ")}` });
  }

  const afterStats = columnStats(after.columns, after.rows);
  for (const col of before.columns) {
    if (!after.columns.includes(col) || ignore.has(col)) continue;
    const b = before.columnStats[col] as ColumnStats;
    const a = afterStats[col] as ColumnStats;
    const jump = a.nullRate - b.nullRate;
    if (jump > policy.nullRateJumpThreshold) {
      const level = policy.protectedColumns.includes(col) ? "deny" : "review";
      findings.push({ level, message: `${before.name}: null rate in "${col}" jumped ${b.nullRate.toFixed(3)} -> ${a.nullRate.toFixed(3)} (threshold ${policy.nullRateJumpThreshold})` });
    }
    const bTypes = b.types.filter((t) => t !== "null").join("/");
    const aTypes = a.types.filter((t) => t !== "null").join("/");
    if (bTypes && aTypes && bTypes !== aTypes) {
      const level = policy.protectedColumns.includes(col) ? "deny" : "review";
      findings.push({ level, message: `${before.name}: type drift in "${col}": ${bTypes} -> ${aTypes}` });
    }
    if (b.numeric && a.numeric && b.numeric.mean !== 0) {
      const rel = Math.abs(a.numeric.mean - b.numeric.mean) / Math.abs(b.numeric.mean);
      if (rel > 0.5) findings.push({ level: "review", message: `${before.name}: numeric mean in "${col}" shifted ${b.numeric.mean.toFixed(4)} -> ${a.numeric.mean.toFixed(4)} (${(rel * 100).toFixed(1)}%)` });
    }
  }

  const removedKeys: string[] = [];
  const addedKeys: string[] = [];
  const changed: FileDiff["changed"] = [];
  let removed = 0, added = 0, changedCount = 0;
  const duplicateKeysAfter: string[] = [];

  if (before.keyColumns && before.keyed) {
    const afterMap = new Map<string, Row>();
    for (const row of after.rows) {
      const { ks, key } = keyString(row, before.keyColumns, before.name);
      if (afterMap.has(ks)) duplicateKeysAfter.push(key.map(display).join("|"));
      else afterMap.set(ks, row);
    }
    if (duplicateKeysAfter.length > 0) {
      findings.push({ level: "deny", message: `${before.name}: duplicate keys after the step: ${[...new Set(duplicateKeysAfter)].slice(0, LIST_CAP).join(", ")}` });
    }
    const compareCols = before.columns.filter((c) => after.columns.includes(c) && !ignore.has(c));
    for (const [ks, entry] of Object.entries(before.keyed)) {
      const afterRow = afterMap.get(ks);
      const keyLabel = entry.key.map(display).join("|");
      if (!afterRow) { removed++; if (removedKeys.length < LIST_CAP) removedKeys.push(keyLabel); continue; }
      const changes: { column: string; from: string; to: string }[] = [];
      for (const col of compareCols) {
        const from = entry.values[col] === undefined ? null : (entry.values[col] as Value);
        const to = afterRow[col] === undefined ? null : (afterRow[col] as Value);
        if (canonical(from) !== canonical(to)) changes.push({ column: col, from: display(from), to: display(to) });
      }
      if (changes.length > 0) {
        changedCount++;
        if (changed.length < LIST_CAP) changed.push({ key: keyLabel, changes });
        for (const ch of changes) {
          if (policy.protectedColumns.includes(ch.column)) {
            findings.push({ level: "deny", message: `${before.name}: protected column "${ch.column}" changed for key ${keyLabel}: ${ch.from} -> ${ch.to}` });
          }
        }
      }
    }
    for (const [ks, row] of afterMap) {
      if (!before.keyed[ks]) {
        added++;
        if (addedKeys.length < LIST_CAP) addedKeys.push(before.keyColumns.map((c) => display(row[c] as Value)).join("|"));
      }
    }
  } else if (before.unkeyed) {
    const afterCounts = new Map<string, { count: number; example: Row }>();
    for (const row of after.rows) {
      const h = rowHash(row, before.columns.filter((c) => after.columns.includes(c)));
      const e = afterCounts.get(h);
      if (e) e.count++; else afterCounts.set(h, { count: 1, example: row });
    }
    // Unkeyed before hashes were computed over all before columns; if a
    // column was removed the hashes cannot match, which is itself the
    // signal (column removal already DENYs above).
    for (const [h, entry] of Object.entries(before.unkeyed)) {
      const a = afterCounts.get(h);
      const missing = entry.count - (a ? a.count : 0);
      if (missing > 0) {
        removed += missing;
        if (removedKeys.length < LIST_CAP) removedKeys.push(`hash:${h.slice(0, 12)} x${missing} ${JSON.stringify(entry.example).slice(0, 80)}`);
      }
    }
    for (const [h, entry] of afterCounts) {
      const b = before.unkeyed[h];
      const extra = entry.count - (b ? b.count : 0);
      if (extra > 0) {
        added += extra;
        if (addedKeys.length < LIST_CAP) addedKeys.push(`hash:${h.slice(0, 12)} x${extra} ${JSON.stringify(entry.example).slice(0, 80)}`);
      }
    }
    if (removed > 0 || added > 0) {
      findings.push({ level: "info", message: `${before.name}: unkeyed mode counts exact-row removals/additions; a changed row appears as one removal plus one addition` });
    }
  }

  removedKeys.sort(); addedKeys.sort();
  return {
    name: before.name, beforeRows: before.rowCount, afterRows: after.rows.length,
    removedKeys, addedKeys, changed,
    counts: { removed, added, changed: changedCount },
    columnsAdded, columnsRemoved,
    duplicateKeysAfter: [...new Set(duplicateKeysAfter)].sort(),
    findings,
  };
}
