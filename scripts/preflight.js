/**
 * Preflight: publishable files must be plain ASCII English with no em or
 * en dashes, no internal names, no personal email addresses, no
 * secret-shaped strings and no global npm install command for this
 * package (it is not on npm yet). The public account name may appear
 * only in the repository URL and the Action usage example. Binary
 * files (the demo GIF) are skipped; the transcript is scanned.
 */
import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join, relative, extname } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;

// Assembled from fragments so this scanner never ships a literal internal
// name and never trips on its own list.
const FORBIDDEN = [
  "tran" + "myphuc",
  "luyen" + "thi",
  "s" + "gh",
  "jack" + "app",
  "ha" + "tch",
  "sand" + "box",
  "ivi" + ".asia",
];
const ACCOUNT = "techdev" + "fun";
const ACCOUNT_ALLOWED = [
  `github.com/${ACCOUNT}/rowledger`,
  `${ACCOUNT}/rowledger@`,
];
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", ".rowledger-replay"]);
const SKIP_FILES = new Set(["package-lock.json", "ledger.json", "receipt.json"]);
const BINARY_EXTS = new Set([".gif", ".png", ".jpg", ".jpeg"]);
const LONG_DIGITS = /\b\d{9,10}\b/;
const NPM_GLOBAL = /npm\s+(install|i)\s+(-g|--global)\s+rowledger/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const SECRET_SHAPES = [
  /ghp_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(api[_-]?key|secret|password|token)\s*[:=]\s*["'][^"']{12,}["']/i,
  /["'][A-Za-z0-9+/]{40,}={0,2}["']/,
];

let failures = 0;

function scan(path) {
  const rel = relative(ROOT, path);
  const buf = readFileSync(path);
  if (BINARY_EXTS.has(extname(path).toLowerCase()) || buf.includes(0)) return;
  const text = buf.toString("utf8");
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    const where = `${rel}:${i + 1}`;
    for (const ch of line) {
      if (ch.codePointAt(0) > 127) {
        console.error(`${where}: non-ASCII character ${JSON.stringify(ch)}`);
        failures++;
        break;
      }
    }
    const lower = line.toLowerCase();
    for (const bad of FORBIDDEN) {
      if (lower.includes(bad)) {
        console.error(`${where}: forbidden internal name`);
        failures++;
      }
    }
    if (
      lower.includes(ACCOUNT) &&
      !ACCOUNT_ALLOWED.some((allowed) => lower.includes(allowed))
    ) {
      console.error(
        `${where}: account name outside repository URL or action example`,
      );
      failures++;
    }
    if (LONG_DIGITS.test(line)) {
      console.error(`${where}: bare 9-10 digit run`);
      failures++;
    }
    if (NPM_GLOBAL.test(line)) {
      console.error(
        `${where}: global npm install command for an unpublished package`,
      );
      failures++;
    }
    if (EMAIL.test(line)) {
      console.error(`${where}: email address in publishable file`);
      failures++;
    }
    for (const shape of SECRET_SHAPES) {
      if (shape.test(line)) {
        console.error(`${where}: secret-shaped string`);
        failures++;
        break;
      }
    }
  });
}

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    const stat = lstatSync(path);
    if (stat.isDirectory()) walk(path);
    else if (!SKIP_FILES.has(entry)) scan(path);
  }
}

walk(ROOT);
if (failures > 0) {
  console.error(`preflight FAILED with ${failures} problem(s)`);
  process.exit(1);
}
console.log("preflight OK: publishable files are clean ASCII English");
