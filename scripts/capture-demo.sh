#!/usr/bin/env bash
# Capture a real demo transcript from the built CLI. The transcript is
# the source of truth for the GIF; nothing in it is hand-written output.
set -u
cd "$(dirname "$0")/.."
OUT="demo/transcript.txt"
mkdir -p demo
{
  echo "# rowledger demo - real CLI output, synthetic data only"
  echo "\$ node dist/cli.js replay"
  node dist/cli.js replay
  echo "exit code: $?"
  echo ""
  echo "\$ node dist/cli.js snapshot examples/train.csv --key id --out /tmp/ledger.json"
  node dist/cli.js snapshot examples/train.csv --key id --out /tmp/ledger.json
  echo "exit code: $?"
  echo ""
  echo "\$ cp examples/train-after-drop.csv /tmp/after/train.csv  # agent step, reports success"
  mkdir -p /tmp/after && cp examples/train-after-drop.csv /tmp/after/train.csv
  echo "\$ node dist/cli.js verify --before /tmp/ledger.json --after /tmp/after/train.csv --policy examples/policy.json"
  node dist/cli.js verify --before /tmp/ledger.json --after /tmp/after/train.csv --policy examples/policy.json
  echo "exit code: $?"
} > "$OUT" 2>&1
echo "wrote $OUT ($(wc -l < "$OUT") lines)"
