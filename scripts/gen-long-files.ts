/**
 * `pnpm gen:long-files`: keeps biome.long-files.json, the list of files in src/
 * that were already over Biome's 300-line limit when the limit came in. Each
 * listed file may not grow past its recorded size. The script only lowers a
 * size or drops a file once it is back under 300; it never adds a file or
 * raises a size, so the list can only shrink. Split a file to get it off.
 * `--check` (CI, `pnpm long-files:drift`) fails when the list is stale.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LIMIT = 300;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "biome.long-files.json");
const biome = join(root, "node_modules", ".bin", "biome");

interface Entry {
  includes: [string];
  linter: {
    rules: {
      style: { noExcessiveLinesPerFile: { level: "error"; options: { maxLines: number } } };
    };
  };
}

function entry(path: string, maxLines: number): Entry {
  return {
    includes: [path],
    linter: {
      rules: { style: { noExcessiveLinesPerFile: { level: "error", options: { maxLines } } } },
    },
  };
}

/** Biome's own line count for each file over LIMIT. Files under it are left out. */
function biomeLineCounts(paths: string[]): Map<string, number> {
  const dir = mkdtempSync(join(tmpdir(), "heel-long-files-"));
  try {
    const rule = { level: "error", options: { maxLines: LIMIT } };
    writeFileSync(
      join(dir, "biome.json"),
      JSON.stringify({ linter: { rules: { style: { noExcessiveLinesPerFile: rule } } } }),
    );
    const run = spawnSync(
      biome,
      [
        "lint",
        `--config-path=${dir}`,
        "--only=style/noExcessiveLinesPerFile",
        "--reporter=json",
        "--max-diagnostics=none",
        ...paths,
      ],
      { cwd: root, encoding: "utf8" },
    );
    const report = JSON.parse(run.stdout) as {
      diagnostics: { message: string; location: { path: string } }[];
    };
    const counts = new Map<string, number>();
    for (const diagnostic of report.diagnostics) {
      const lines = /too many lines \((\d+)\)/.exec(diagnostic.message)?.[1];
      if (lines !== undefined) counts.set(diagnostic.location.path, Number(lines));
    }
    return counts;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const listed: Entry[] = JSON.parse(readFileSync(target, "utf8")).overrides;
const counts = biomeLineCounts(listed.map((e) => e.includes[0]));
const kept = listed.flatMap((e) => {
  const path = e.includes[0];
  const count = counts.get(path);
  if (count === undefined) return [];
  return [
    entry(path, Math.min(count, e.linter.rules.style.noExcessiveLinesPerFile.options.maxLines)),
  ];
});
const fresh = { overrides: kept };

if (process.argv.includes("--check")) {
  if (JSON.stringify(fresh) !== JSON.stringify({ overrides: listed })) {
    console.error("biome.long-files.json is stale. Run `pnpm gen:long-files` and commit it.");
    process.exit(1);
  }
  console.error(`long files: up to date (${kept.length} files over ${LIMIT} lines)`);
} else {
  writeFileSync(target, `${JSON.stringify(fresh, null, 2)}\n`);
  spawnSync(biome, ["format", "--write", target], { cwd: root, stdio: "ignore" });
  console.error(`wrote biome.long-files.json (${kept.length} files over ${LIMIT} lines)`);
}
