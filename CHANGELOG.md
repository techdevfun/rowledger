# Changelog

## 0.1.0 - 2026-12-27

- First release. snapshot/verify/replay/init/explain/mcp commands.
- CSV (RFC 4180), TSV, JSONL/NDJSON and JSON array inputs.
- Keyed and unkeyed (full-row hash multiset) row identity.
- Policy verdicts PASS/REVIEW/DENY with exit codes 0/1/2, hash-sealed
  ledger and receipt JSON.
- Composite GitHub Action and stdio MCP server. Zero runtime
  dependencies, Node 20 or newer.
