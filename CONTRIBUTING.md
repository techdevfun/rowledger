# Contributing

Thanks for helping. rowledger is small on purpose: zero runtime
dependencies, offline, deterministic.

## Develop

    npm ci --ignore-scripts
    npm run build
    npm test
    npm run preflight
    node dist/cli.js replay

## Rules that keep the gate honest

- A malformed input or policy must error with exit 2. A false PASS is
  the worst bug class here; add a test for any new input shape.
- New checks need a unit test and, where the CLI surface changes, an
  e2e test. Tests use node --test with an explicit file list.
- Public files stay plain ASCII English; preflight enforces it.
- No network calls in product code, no new runtime dependencies
  without a strong reason stated in the pull request.

## Reporting bugs

Use the bug report template. Include the ledger, the after file (or a
minimal synthetic pair), the policy and the exact command. Never paste
real datasets or secrets into an issue.
