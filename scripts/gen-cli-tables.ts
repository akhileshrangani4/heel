/**
 * `pnpm gen:cli-tables --gh=/usr/bin/gh --kubectl=/usr/local/bin/kubectl`:
 * regenerates the gh and kubectl command tables under
 * src/definitions/cli/generated/ from the binaries themselves.
 * lib/cli-probes.ts probes each binary and explains why that runs nothing.
 */
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { CommandTable } from "../src/definitions/cli/cobra.ts";
import { buildTable, key, pool, sandboxedProber } from "./lib/cli-probes.ts";
import { missingInheritedFlags, missingRepoFlags } from "./lib/cli-table-checks.ts";
import {
  type ListedCommand,
  parseGhReference,
  parseKubectlHelp,
  renderTable,
} from "./lib/cli-tables.ts";

const root = join(import.meta.dirname, "..");
const OUT_DIR = join(root, "src/definitions/cli/generated");

const { values } = parseArgs({
  options: { gh: { type: "string" }, kubectl: { type: "string" } },
});
if (values.gh === undefined || values.kubectl === undefined) {
  console.error("usage: pnpm gen:cli-tables --gh=<absolute path> --kubectl=<absolute path>");
  process.exit(64);
}

async function ghTable(bin: string): Promise<CommandTable> {
  const probe = sandboxedProber(bin);
  const version = /gh version (\S+)/.exec((await probe(["--version"])).output)?.[1];
  if (version === undefined) throw new Error("could not read gh --version");
  const reference = await probe(["help", "reference"]);
  if (reference.code !== 0) throw new Error(`gh help reference failed:\n${reference.output}`);
  // The reference has no section for the root; gh defines these two itself.
  const rootCommand: ListedCommand = {
    path: [],
    aliases: [],
    flags: [
      { long: "help", short: "" },
      { long: "version", short: "" },
    ],
  };
  const listed = [rootCommand, ...parseGhReference(reference.output)];
  const { table, probed } = await buildTable("gh", version, listed, probe, {
    normalizeUnderscores: false,
    defaultHelpFlag: false,
  });
  // Every flag a help page lists as inherited must reach the command through a parent's
  // persistent flags; a lost `-R` would leave heel unable to parse the repo a command acts on.
  const problems: string[] = [];
  for (const command of probed) {
    if (command.inherited === undefined || command.listed.path.length === 0) continue;
    const path = key(command.listed.path);
    if (command.inherited.length === 0) problems.push(`gh ${path}: help lists no inherited flags`);
    for (const flag of missingInheritedFlags(table, command.listed.path, command.inherited)) {
      problems.push(`gh ${path}: inherits ${flag}, but no parent has it as persistent`);
    }
  }
  for (const path of missingRepoFlags(table)) problems.push(`gh ${path}: no -R/--repo`);
  if (problems.length > 0) throw new Error(`gh table is missing flags:\n${problems.join("\n")}`);
  return table;
}

async function kubectlTable(bin: string): Promise<CommandTable> {
  const probe = sandboxedProber(bin);
  const versionOutput = (await probe(["version", "--client"])).output;
  const version = /Client Version: v?(\S+)/.exec(versionOutput)?.[1];
  if (version === undefined) throw new Error("could not read kubectl version --client");
  const globals = parseKubectlHelp((await probe(["options"])).output).flags;
  const listed: ListedCommand[] = [{ path: [], aliases: [], flags: globals }];
  let frontier: (readonly string[])[] = [[]];
  while (frontier.length > 0) {
    const pages = await pool(
      frontier.map((path) => async () => {
        const page = await probe([...path, "--help"]);
        if (page.code !== 0) throw new Error(`kubectl ${key(path)} --help failed:\n${page.output}`);
        return { path, page: parseKubectlHelp(page.output) };
      }),
    );
    frontier = [];
    for (const { path, page } of pages) {
      if (path.length > 0) listed.push({ path, aliases: page.aliases, flags: page.flags });
      frontier.push(...page.subcommands.map((name) => [...path, name]));
    }
  }
  const { table } = await buildTable("kubectl", version, listed, probe, {
    normalizeUnderscores: true,
    defaultHelpFlag: true,
  });
  return table;
}

function formatGenerated(files: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      join(root, "node_modules/.bin/biome"),
      ["format", "--write", ...files],
      (error, _stdout, stderr) => {
        if (error === null) resolve();
        else reject(new Error(stderr));
      },
    );
  });
}

const [gh, kubectl] = await Promise.all([ghTable(values.gh), kubectlTable(values.kubectl)]);
const ghFile = join(OUT_DIR, "gh-table.ts");
const kubectlFile = join(OUT_DIR, "kubectl-table.ts");
writeFileSync(ghFile, renderTable("GH_TABLE", gh, `gh ${gh.version}`));
writeFileSync(kubectlFile, renderTable("KUBECTL_TABLE", kubectl, `kubectl ${kubectl.version}`));
await formatGenerated([ghFile, kubectlFile]);
process.stdout.write(
  `gh ${gh.version}: ${Object.keys(gh.commands).length} commands\n` +
    `kubectl ${kubectl.version}: ${Object.keys(kubectl.commands).length} commands\n`,
);
