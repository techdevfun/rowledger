import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "dist", "cli.js");
function run(args, cwd) {
  const r = spawnSync("node", [CLI, ...args], { cwd, encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
}
function dir(files) {
  const d = mkdtempSync(join(tmpdir(), "rowledger-e2e-"));
  for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), c);
  return d;
}
const CSV = "id,label,score\nr1,common,0.9\nr2,rare,0.4\nr3,common,0.7\n";

test("cli snapshot then verify clean exit 0", () => {
  const d = dir({ "data.csv": CSV });
  assert.equal(run(["snapshot", "data.csv", "--key", "id", "--out", "ledger.json"], d).code, 0);
  const v = run(["verify", "--before", "ledger.json", "--after", "data.csv"], d);
  assert.equal(v.code, 0); assert.match(v.out, /Verdict: PASS/);
});

test("cli verify removed row exit 2 names key, receipt written", () => {
  const d = dir({ "data.csv": CSV });
  run(["snapshot", "data.csv", "--key", "id", "--out", "ledger.json"], d);
  writeFileSync(join(d, "data.csv"), "id,label,score\nr1,common,0.9\nr3,common,0.7\n");
  const v = run(["verify", "--before", "ledger.json", "--after", "data.csv", "--out", "receipt.json"], d);
  assert.equal(v.code, 2); assert.match(v.out, /removed keys: r2/); assert.match(v.out, /Verdict: DENY/);
  const receipt = JSON.parse(readFileSync(join(d, "receipt.json"), "utf8"));
  assert.equal(receipt.verdict, "DENY"); assert.equal(receipt.totals.removed, 1);
});

test("cli verify added row exit 1 REVIEW, --json parses", () => {
  const d = dir({ "data.csv": CSV });
  run(["snapshot", "data.csv", "--key", "id", "--out", "ledger.json"], d);
  writeFileSync(join(d, "data.csv"), CSV + "r4,rare,0.1\n");
  const v = run(["verify", "--before", "ledger.json", "--after", "data.csv", "--json"], d);
  assert.equal(v.code, 1);
  assert.equal(JSON.parse(v.out).verdict, "REVIEW");
});

test("cli malformed inputs exit 2, never PASS", () => {
  const d = dir({ "data.csv": CSV, "bad.csv": 'id\n"unterminated\n', "policy.json": "{nope" });
  run(["snapshot", "data.csv", "--key", "id", "--out", "ledger.json"], d);
  for (const args of [
    ["verify", "--before", "ledger.json", "--after", "bad.csv"],
    ["verify", "--before", "missing.json", "--after", "data.csv"],
    ["verify", "--before", "ledger.json", "--after", "data.csv", "--policy", "policy.json"],
    ["verify", "--after", "data.csv"],
    ["snapshot", "nope.csv"],
    ["snapshot", "data.csv", "--key", "nosuchcol"],
    ["frobnicate"],
  ]) {
    const v = run(args, d);
    assert.equal(v.code, 2, args.join(" "));
    assert.doesNotMatch(v.out, /Verdict: PASS/);
  }
});

test("cli replay DENY then PASS, exit 0", () => {
  const d = dir({});
  const v = run(["replay"], d);
  assert.equal(v.code, 0);
  assert.match(v.out, /Verdict: DENY/);
  assert.match(v.out, /row-025/);
  assert.match(v.out, /Verdict: PASS/);
  assert.match(v.out, /calibration: OK/);
});

test("cli init scaffolds and example DENYs", () => {
  const d = dir({});
  assert.equal(run(["init", "ex"], d).code, 0);
  assert.ok(existsSync(join(d, "ex", "before.csv")));
  assert.equal(run(["init", "ex"], d).code, 2);
  run(["snapshot", "ex/before.csv", "--key", "id", "--out", "ex/ledger.json"], d);
  execFileSync("cp", [join(d, "ex", "after.csv"), join(d, "ex", "before.csv")]);
  const v = run(["verify", "--before", "ex/ledger.json", "--after", "ex/before.csv", "--policy", "ex/policy.json"], d);
  assert.equal(v.code, 2); assert.match(v.out, /r2/);
});

test("cli explain topics and bad topic", () => {
  const d = dir({});
  assert.match(run(["explain", "incident"], d).out, /91 dataset examples/);
  assert.match(run(["explain", "ledger"], d).out, /Canonical/);
  assert.match(run(["explain", "policy"], d).out, /maxRemoved/);
  assert.equal(run(["explain", "nope"], d).code, 2);
  assert.equal(run(["--help"], d).code, 0);
});

test("mcp protocol round-trip: initialize, tools/list, verify DENY, errors", () => {
  const d = dir({ "data.csv": CSV });
  run(["snapshot", "data.csv", "--key", "id", "--out", "ledger.json"], d);
  writeFileSync(join(d, "data.csv"), "id,label,score\nr1,common,0.9\n");
  const input = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "verify", arguments: { before: join(d, "ledger.json"), after: [join(d, "data.csv")] } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "verify", arguments: { before: join(d, "nope.json"), after: [] } } },
    { jsonrpc: "2.0", id: 5, method: "no/such" },
  ].map((m) => JSON.stringify(m)).join("\n") + "\nnot json\n";
  const r = spawnSync("node", [CLI, "mcp"], { input, encoding: "utf8", cwd: d });
  const lines = r.stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].result.serverInfo.name, "rowledger");
  assert.deepEqual(lines[1].result.tools.map((t) => t.name), ["snapshot", "verify", "explain"]);
  const verdict = JSON.parse(lines[2].result.content[0].text);
  assert.equal(verdict.verdict, "DENY"); assert.equal(verdict.totals.removed, 2);
  assert.equal(lines[3].result.isError, true);
  assert.equal(lines[4].error.code, -32601);
  assert.equal(lines[5].error.code, -32700);
});

test("preflight catches a planted violation and passes clean tree", () => {
  const clean = spawnSync("node", [join(ROOT, "scripts", "preflight.js")], { encoding: "utf8" });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  const planted = join(ROOT, "examples", "planted-violation.txt");
  writeFileSync(planted, "run: npm " + "install -g " + "row" + "ledger\n");
  try {
    const bad = spawnSync("node", [join(ROOT, "scripts", "preflight.js")], { encoding: "utf8" });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout + bad.stderr, /global npm install/);
  } finally {
    execFileSync("rm", [planted]);
  }
});
