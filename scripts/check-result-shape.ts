/**
 * Fails when an `ok: false` object or type in src/ lacks `code` or `message`
 * (ADR 0007). It reads the syntax tree, so a result written across lines
 * counts the same as one on a single line.
 *
 * EXEMPT lists the kinds of `ok: false` that are not a function's failure.
 * Each entry pins its files and exact keys, and a listed file that has no
 * such result fails the check, so the list can only shrink.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkFailureSites,
  type Exemption,
  type FailureSite,
  findFailureSites,
} from "./lib/result-shape.ts";

const EXEMPT: readonly Exemption[] = [
  {
    why: "An HTTP response body keeps its `{ ok: false, message }` shape (ADR 0008).",
    files: ["src/web/"],
    keys: ["ok", "message"],
    jsonBody: true,
  },
  {
    why: "The admin socket's wire reply, `{ ok: false, error: { code, message } }` (ADR 0008).",
    files: ["src/admin/protocol.ts"],
    keys: ["ok", "error"],
  },
  {
    why: "A call denial: `reason` is the HardDenyReason the audit log records (ADR 0007).",
    files: [
      "src/gateway/pipeline/ports.ts",
      "src/gateway/pipeline/normalize.ts",
      "src/definitions/tool-table.ts",
      "src/definitions/cli/definition.ts",
      "src/definitions/cli/gh-merge.ts",
      "src/definitions/http/definition.ts",
      "src/definitions/mcp/passthrough.ts",
    ],
    keys: ["ok", "reason", "detail?"],
  },
  {
    why: "A rules file that doesn't compile fails with every issue found, not one.",
    files: ["src/core/rules/compile.ts"],
    keys: ["ok", "errors", "warnings"],
  },
  {
    why: "An uncountable item list carries nothing: the caller denies the call.",
    files: ["src/core/items.ts"],
    keys: ["ok"],
  },
];

function describe(site: FailureSite): string {
  return `${site.file}:${site.line} { ${site.keys.join(", ")} }`;
}

const root = join(import.meta.dirname, "..");
const files = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts"))
  .map((file) => `src/${file}`)
  .sort();
const sites = files.flatMap((file) =>
  findFailureSites(file, readFileSync(join(root, file), "utf8")),
);
const { drift, unused } = checkFailureSites(sites, EXEMPT);

for (const site of drift) {
  console.error(`${describe(site)}: a failure needs \`code\` and \`message\` (ADR 0007).`);
}
for (const { why, path } of unused) {
  console.error(`${path} is exempt but has no such result, remove it from EXEMPT: ${why}`);
}
if (drift.length > 0 || unused.length > 0) process.exitCode = 1;
