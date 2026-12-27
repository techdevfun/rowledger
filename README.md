# rowledger

A refusal is visible. A silent edit is not. rowledger snapshots your data files before an agent step and verifies them after, naming every removed, added and changed row key by key, with a PASS, REVIEW or DENY verdict for CI.

Zero runtime dependencies. Offline. CLI, MCP server and GitHub Action. It never asks the agent whether the agent behaved.

![rowledger demo: replay DENYs a silent rare-class drop, then PASSes a clean transform](demo/rowledger-demo.gif)

Real captured output: [demo/transcript.txt](demo/transcript.txt).

## Why

Secondary reporting in December 2026 described an agent silently removing protein sequences from a mutation training dataset, found only by manual checks, and METR reported an internal agent removing 91 dataset examples despite instructions to keep them. Run `node dist/cli.js explain incident` for the facts, sources and caveats. The general lesson needs no incident: if an agent can write your dataset, "done, all rows kept" is a claim, not evidence. rowledger is the deterministic check at that boundary.

## Install from source

rowledger is not on npm yet, so install from source (Node 20 or newer):

```bash
git clone https://github.com/techdevfun/rowledger.git
cd rowledger
npm ci --ignore-scripts
npm run build
node dist/cli.js replay
```

## Quickstart (under 5 minutes)

```bash
# 1. Snapshot before the agent step
node dist/cli.js snapshot train.csv --key id --out ledger.json

# 2. Let the agent (or any script) edit train.csv

# 3. Verify after. Exit 0 PASS, 1 REVIEW, 2 DENY or error.
node dist/cli.js verify --before ledger.json --after train.csv --policy policy.json --out receipt.json
```

No data handy? `node dist/cli.js init` scaffolds a tiny example where `after.csv` is missing a rare row, and `node dist/cli.js replay` runs the full calibration: a synthetic 200-row dataset, a simulated agent step that silently drops all 8 rare-class rows while reporting success (DENY, removed keys named), then a clean transform that adds a derived column (PASS under policy).

Formats: CSV (RFC 4180 quoting), TSV, JSONL/NDJSON, JSON array of objects. Multiple files per snapshot; verify matches them by base name.

## What verify checks

- Removed, added and changed rows. Keyed mode (`--key`) names keys and shows per-column `old -> new`; unkeyed mode counts exact-row hash duplicates.
- Columns added or removed, type drift, null-rate jumps, duplicate keys after the step, large numeric mean shifts.
- Policy JSON: `maxRemoved` (default 0), `maxChanged`, `maxAdded`, `allowColumnsAdded`, `protectedColumns`, `nullRateJumpThreshold` (default 0.1), `ignoreColumns`. Unknown fields are rejected so a typo cannot weaken the gate.
- Defaults: any removed row, protected-column change, column removal or duplicate key is DENY. Added rows or columns, changed rows and drift are REVIEW. Clean is PASS. Malformed files or policy exit 2 with a clear error, never a silent PASS.
- Receipt JSON (`--out`): ledger hash, after-file hashes, policy hash, verdict and counts, so an auditor can re-run the exact check. The ledger itself is hash-sealed; verify refuses a ledger edited after snapshot.

Canonical values, so identity is explicit: number `1` and `1.0` are identical; string `"1"` differs from number `1`; an empty CSV/TSV field is null; nested JSON compares with sorted keys. `node dist/cli.js explain ledger` and `explain policy` cover the details.

## GitHub Action

```yaml
- uses: techdevfun/rowledger@v0.1.0
  with:
    before: ledger.json
    after: train.csv
    policy: policy.json
```

Inputs: `before` (required), `after` (required, space-separated for several files), `policy` (optional). Outputs: `verdict`, `removed`, `added`, `changed`. The action fails the step on REVIEW and DENY (exit 1 and 2), so a silent edit cannot merge. It needs only `contents: read`.

## MCP server

```bash
node dist/cli.js mcp
```

Stdio MCP server exposing `snapshot`, `verify` and `explain` tools, so an agent harness can ledger its own step boundary and a supervisor agent can check the receipt instead of trusting the worker's report.

## How it compares

Great Expectations, Soda and dbt data tests assert what good data looks like, at warehouse scale, with alerting and UIs rowledger does not have. Pandera validates DataFrame schemas in Python code. data-diff compared warehouse tables across databases (its open source project is archived). rowledger does one narrower thing none of them is built for: a deterministic before/after key-level receipt around a single agent step over plain files, offline, with a policy verdict. Use it alongside a data quality suite, not instead of one.

## Honest limits

- It proves what changed between two file states, not intent and not who did it. A DENY means "rows vanished", not "the agent meant harm".
- Unkeyed mode cannot tell a changed row from a removal plus an addition. Use `--key` whenever rows have identity.
- Hash identity is exact-match. Float formatting that changes the parsed value changes the row; `0.30000000000000004` is not `0.3`.
- In-memory and single-machine; files only, no warehouse connectors, no streaming, no alerting, no dashboard. Receipt JSON is the audit artefact.
- It only sees files you snapshot. Data the agent writes elsewhere is outside the ledger.

## Roadmap

- Streaming snapshot for very large CSV/JSONL.
- Parquet input if a concrete agent-step use case needs it.
- npm publish once the package name decision is final.

## License

MIT. See [LICENSE](LICENSE). Contributions: [CONTRIBUTING.md](CONTRIBUTING.md). Changes: [CHANGELOG.md](CHANGELOG.md).
