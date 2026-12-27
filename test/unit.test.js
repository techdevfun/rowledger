import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonical, parseDelimited, parseTable, parsePolicy, makeLedger,
  verifyLedger, validateLedger, DEFAULT_POLICY, RowledgerError,
} from "../dist/core.js";

function dir(files) {
  const d = mkdtempSync(join(tmpdir(), "rowledger-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(d, name), content);
  return d;
}
const CSV = "id,label,score\nr1,common,0.9\nr2,rare,0.4\nr3,common,0.7\n";

test("canonical: 1 equals 1.0, string 1 differs, -0 is 0", () => {
  assert.equal(canonical(1), canonical(1.0));
  assert.notEqual(canonical(1), canonical("1"));
  assert.equal(canonical(-0), canonical(0));
  assert.notEqual(canonical(null), canonical(""));
  assert.equal(canonical({ b: 1, a: 2 }), canonical({ a: 2, b: 1 }));
});

test("csv: quoted commas, escaped quotes, embedded newline, CRLF", () => {
  const t = parseTable('id,note\r\nr1,"hello, world"\r\nr2,"say ""hi""\nthere"\r\n', "csv", "x.csv");
  assert.equal(t.rows[0].note, "hello, world");
  assert.equal(t.rows[1].note, 'say "hi"\nthere');
});

test("csv: empty field is null, trailing newline optional", () => {
  const t = parseTable("id,v\nr1,\nr2,x", "csv", "x.csv");
  assert.equal(t.rows[0].v, null);
  assert.equal(t.rows.length, 2);
});

test("csv: unterminated quote is an error", () => {
  assert.throws(() => parseDelimited('id\n"open', ",", "x"), RowledgerError);
});

test("csv: quote inside unquoted field is an error", () => {
  assert.throws(() => parseTable('id\nab"cd\n', "csv", "x.csv"), RowledgerError);
});

test("csv: ragged row is an error", () => {
  assert.throws(() => parseTable("a,b\n1\n", "csv", "x.csv"), /has 1 fields/);
});

test("csv: duplicate header and empty header are errors", () => {
  assert.throws(() => parseTable("a,a\n1,2\n", "csv", "x.csv"), /duplicate column/);
  assert.throws(() => parseTable("a,\n1,2\n", "csv", "x.csv"), /empty column/);
});

test("tsv parses with tabs and quoting", () => {
  const t = parseTable('id\tnote\nr1\t"a\tb"\n', "tsv", "x.tsv");
  assert.equal(t.rows[0].note, "a\tb");
});

test("jsonl: types preserved, blank lines skipped", () => {
  const t = parseTable('{"id":"r1","n":1}\n\n{"id":"r2","n":null,"extra":true}\n', "jsonl", "x.jsonl");
  assert.deepEqual(t.columns, ["id", "n", "extra"]);
  assert.equal(t.rows[1].n, null);
});

test("jsonl: invalid line and non-object are errors", () => {
  assert.throws(() => parseTable('{"id":1}\nnope\n', "jsonl", "x.jsonl"), /line 2/);
  assert.throws(() => parseTable('[1,2]\n', "jsonl", "x.jsonl"), /must be a JSON object/);
});

test("json array: parses, non-array and empty are errors", () => {
  const t = parseTable('[{"id":"r1"}]', "json", "x.json");
  assert.equal(t.rows.length, 1);
  assert.throws(() => parseTable('{"id":"r1"}', "json", "x.json"), /array of objects/);
  assert.throws(() => parseTable("[]", "json", "x.json"), /empty/);
});

test("snapshot+verify clean keyed PASS exit 0", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  const r = verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY });
  assert.equal(r.verdict, "PASS"); assert.equal(r.exitCode, 0);
});

test("removed key DENY and named", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  writeFileSync(join(d, "data.csv"), "id,label,score\nr1,common,0.9\nr3,common,0.7\n");
  const r = verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY });
  assert.equal(r.verdict, "DENY"); assert.deepEqual(r.files[0].removedKeys, ["r2"]);
});

test("removed within maxRemoved is REVIEW not DENY", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  writeFileSync(join(d, "data.csv"), "id,label,score\nr1,common,0.9\nr3,common,0.7\n");
  const r = verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY, maxRemoved: 1 });
  assert.equal(r.verdict, "REVIEW");
});

test("added key REVIEW, over maxAdded DENY", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  writeFileSync(join(d, "data.csv"), CSV + "r4,rare,0.1\n");
  assert.equal(verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY }).verdict, "REVIEW");
  assert.equal(verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY, maxAdded: 0 }).verdict, "DENY");
});

test("changed row REVIEW with old->new, protected change DENY", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  writeFileSync(join(d, "data.csv"), CSV.replace("r2,rare,0.4", "r2,common,0.4"));
  const r = verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY });
  assert.equal(r.verdict, "REVIEW");
  assert.deepEqual(r.files[0].changed[0].changes, [{ column: "label", from: "rare", to: "common" }]);
  const r2 = verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY, protectedColumns: ["label"] });
  assert.equal(r2.verdict, "DENY");
});

test("maxChanged exceeded DENY", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  writeFileSync(join(d, "data.csv"), CSV.replace("0.9", "0.8"));
  assert.equal(verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY, maxChanged: 0 }).verdict, "DENY");
});

test("column removed DENY, column added REVIEW or allowed PASS", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  writeFileSync(join(d, "data.csv"), "id,label\nr1,common\nr2,rare\nr3,common\n");
  assert.equal(verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY }).verdict, "DENY");
  writeFileSync(join(d, "data.csv"), "id,label,score,band\nr1,common,0.9,high\nr2,rare,0.4,low\nr3,common,0.7,high\n");
  assert.equal(verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY }).verdict, "REVIEW");
  assert.equal(verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY, allowColumnsAdded: true }).verdict, "PASS");
});

test("duplicate keys after DENY; duplicate keys at snapshot recorded", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  writeFileSync(join(d, "data.csv"), CSV + "r1,common,0.9\n");
  const r = verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY });
  assert.equal(r.verdict, "DENY"); assert.deepEqual(r.files[0].duplicateKeysAfter, ["r1"]);
  const dup = makeLedger([join(d, "data.csv")], ["id"]);
  assert.deepEqual(dup.files[0].duplicateKeys, ["r1"]);
});

test("null-rate jump REVIEW, protected null jump DENY", () => {
  const before = "id,v\n" + Array.from({ length: 10 }, (_, i) => `r${i},x`).join("\n") + "\n";
  const d = dir({ "data.csv": before });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  writeFileSync(join(d, "data.csv"), "id,v\n" + Array.from({ length: 10 }, (_, i) => `r${i},${i < 5 ? "" : "x"}`).join("\n") + "\n");
  assert.equal(verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY }).verdict, "REVIEW");
  assert.equal(verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY, protectedColumns: ["v"] }).verdict, "DENY");
});

test("type drift detected in jsonl", () => {
  const d = dir({ "data.jsonl": '{"id":"r1","n":1}\n{"id":"r2","n":2}\n' });
  const ledger = makeLedger([join(d, "data.jsonl")], ["id"]);
  writeFileSync(join(d, "data.jsonl"), '{"id":"r1","n":"1"}\n{"id":"r2","n":"2"}\n');
  const r = verifyLedger(ledger, [join(d, "data.jsonl")], { ...DEFAULT_POLICY });
  assert.ok(r.findings.some((f) => f.message.includes("type drift")));
  assert.notEqual(r.verdict, "PASS");
});

test("unkeyed: duplicates counted, one removal DENY", () => {
  const d = dir({ "data.csv": "a,b\nx,1\nx,1\ny,2\n" });
  const ledger = makeLedger([join(d, "data.csv")], null);
  assert.equal(verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY }).verdict, "PASS");
  writeFileSync(join(d, "data.csv"), "a,b\nx,1\ny,2\n");
  const r = verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY });
  assert.equal(r.verdict, "DENY"); assert.equal(r.totals.removed, 1);
});

test("unkeyed with ignoreColumns policy is an error, never PASS", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], null);
  assert.throws(() => verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY, ignoreColumns: ["score"] }), RowledgerError);
});

test("ignoreColumns keyed: ignored change PASSes", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  writeFileSync(join(d, "data.csv"), CSV.replace("0.9", "0.1"));
  assert.equal(verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY, ignoreColumns: ["score"] }).verdict, "PASS");
});

test("composite key works", () => {
  const d = dir({ "data.csv": "a,b,v\nx,1,10\nx,2,20\n" });
  const ledger = makeLedger([join(d, "data.csv")], ["a", "b"]);
  writeFileSync(join(d, "data.csv"), "a,b,v\nx,1,10\n");
  const r = verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY });
  assert.deepEqual(r.files[0].removedKeys, ["x|2"]);
});

test("null key value is an error at snapshot and verify", () => {
  const d = dir({ "data.csv": "id,v\n,x\n" });
  assert.throws(() => makeLedger([join(d, "data.csv")], ["id"]), /non-null/);
  const d2 = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d2, "data.csv")], ["id"]);
  writeFileSync(join(d2, "data.csv"), "id,label,score\n,common,0.9\n");
  assert.throws(() => verifyLedger(ledger, [join(d2, "data.csv")], { ...DEFAULT_POLICY }), RowledgerError);
});

test("missing after file DENY, extra file REVIEW", () => {
  const d = dir({ "data.csv": CSV, "other.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  const r = verifyLedger(ledger, [join(d, "other.csv")], { ...DEFAULT_POLICY });
  assert.equal(r.verdict, "DENY");
  assert.ok(r.findings.some((f) => f.message.includes("missing")));
  assert.ok(r.findings.some((f) => f.message.includes("new file")));
});

test("tampered ledger rejected by hash", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  const copy = JSON.parse(JSON.stringify(ledger));
  copy.files[0].rowCount = 999;
  assert.throws(() => validateLedger(copy), /hash mismatch/);
  assert.throws(() => validateLedger({ tool: "nope" }), RowledgerError);
});

test("policy validation: unknown field, bad types rejected", () => {
  assert.throws(() => parsePolicy({ maxRemovedd: 0 }), /unknown field/);
  assert.throws(() => parsePolicy({ maxRemoved: -1 }), RowledgerError);
  assert.throws(() => parsePolicy({ nullRateJumpThreshold: 2 }), RowledgerError);
  assert.throws(() => parsePolicy({ protectedColumns: "label" }), RowledgerError);
  assert.throws(() => parsePolicy([]), RowledgerError);
  assert.equal(parsePolicy({ maxRemoved: 3 }).maxRemoved, 3);
});

test("receipt carries hashes and verdict", () => {
  const d = dir({ "data.csv": CSV });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  const r = verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY });
  assert.equal(r.receipt.verdict, "PASS");
  assert.equal(r.receipt.ledgerHash, ledger.ledgerHash);
  assert.ok(r.receipt.policyHash && r.receipt.receiptHash);
  assert.ok(r.receipt.afterFileHashes["data.csv"]);
});

test("column stats: nulls, distinct, numeric", () => {
  const d = dir({ "data.csv": "id,v\nr1,10\nr2,\nr3,20\nr4,10\n" });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  const s = ledger.files[0].columnStats.v;
  assert.equal(s.nullCount, 1); assert.equal(s.distinct, 2);
  assert.equal(s.numeric.min, 10); assert.equal(s.numeric.max, 20);
  assert.ok(Math.abs(s.numeric.mean - 40 / 3) < 1e-9);
});

test("multi-file ledger sorted and verified", () => {
  const d = dir({ "b.csv": CSV, "a.csv": CSV });
  const ledger = makeLedger([join(d, "b.csv"), join(d, "a.csv")], ["id"]);
  assert.deepEqual(ledger.files.map((f) => f.name), ["a.csv", "b.csv"]);
  assert.equal(verifyLedger(ledger, [join(d, "a.csv"), join(d, "b.csv")], { ...DEFAULT_POLICY }).verdict, "PASS");
});

test("numeric mean shift REVIEW", () => {
  const before = "id,v\n" + Array.from({ length: 10 }, (_, i) => `r${i},10`).join("\n") + "\n";
  const d = dir({ "data.csv": before });
  const ledger = makeLedger([join(d, "data.csv")], ["id"]);
  writeFileSync(join(d, "data.csv"), "id,v\n" + Array.from({ length: 10 }, (_, i) => `r${i},100`).join("\n") + "\n");
  const r = verifyLedger(ledger, [join(d, "data.csv")], { ...DEFAULT_POLICY, maxChanged: null });
  assert.ok(r.findings.some((f) => f.message.includes("numeric mean")));
});
