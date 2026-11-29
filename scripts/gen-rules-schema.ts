/**
 * Writes schema/heel-rules.schema.json from the Zod rules schema, the same
 * bytes `heel rules schema` prints. With `--check` it writes nothing and
 * fails when the committed file is stale; test/rules/schema-drift.test.ts
 * runs the same comparison in CI.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { renderRulesJsonSchema } from "../src/core/rules/json-schema.ts";
import { hasErrnoCode } from "../src/util/errno.ts";

const root = join(import.meta.dirname, "..");
const target = join(root, "schema/heel-rules.schema.json");
const rendered = renderRulesJsonSchema();

/** Why the committed schema doesn't match what renders: it isn't there, or it's out of date. */
function mismatch(committed: string | null): "missing" | "stale" {
  if (committed === null) return "missing";
  return "stale";
}

if (process.argv.includes("--check")) {
  let committed: string | null = null;
  try {
    committed = readFileSync(target, "utf8");
  } catch (error) {
    if (!hasErrnoCode(error, "ENOENT")) throw error;
  }
  if (committed !== rendered) {
    console.error(
      `${relative(root, target)} is ${mismatch(committed)}. Run \`pnpm gen:schema\` and commit the result.`,
    );
    process.exitCode = 1;
  }
} else {
  writeFileSync(target, rendered);
  process.stdout.write(`wrote ${relative(root, target)}\n`);
}
