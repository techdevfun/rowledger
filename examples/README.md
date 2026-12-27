# Examples

- `train.csv` - five training rows, two of them rare-class.
- `train-after-drop.csv` - the same file after a step that silently
  dropped both rare rows. Copy it over a file named `train.csv` to
  verify against a ledger of the original (verify matches base names).
- `policy.json` - zero removals allowed, label protected, added
  columns allowed.
- `policy-deny-all.json` - strictest policy, used by the CI action
  smoke test to prove the gate fails closed.

From the repo root:

    node dist/cli.js snapshot examples/train.csv --key id --out /tmp/ledger.json
    mkdir -p /tmp/after && cp examples/train-after-drop.csv /tmp/after/train.csv
    node dist/cli.js verify --before /tmp/ledger.json --after /tmp/after/train.csv --policy examples/policy.json

Expected: DENY, exit 2, removed keys r2 and r4 named.
