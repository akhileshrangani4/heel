import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { defaultHeelHome } from "../config/load.ts";
import { createMasterKeyFile } from "../vault/key.ts";

/**
 * `heel init`: everything a first `heel serve` needs, in one
 * place, without overwriting anything that's already there: the home
 * directory, the master key, a small heel.yaml, and starter rules. It ends
 * with the next commands to run.
 */

export const STARTER_CONFIG = `# heel's settings. Every key: https://useheel.dev/docs/configuration
listen:
  # Where agents connect (MCP, the HTTP proxy, heel run).
  agent: 127.0.0.1:7300
  # The approval page. public_url follows this port unless you set it.
  human: 127.0.0.1:7301
`;

export const STARTER_RULES = `# Your rules. The first rule that matches decides; nothing matching is denied.
# Every key and many recipes: https://useheel.dev/docs/rules-reference
rules:
  # Reads run: anything a built-in service marks as read-only.
  - name: reads
    match: { kind: read }
    then: allow

  # Everything else waits for you to approve it with your passkey.
  - name: everything-else-asks
    match: {}
    then: ask
`;

export interface InitStep {
  what: string;
  done: "created" | "kept";
}

const DONE_WORD: Record<InitStep["done"], string> = { created: "created", kept: "kept   " };

function stepLine(step: InitStep): string {
  return `  ${DONE_WORD[step.done]}  ${step.what}`;
}

/** Pure where it can be: does each step in `home`, returning what it did. */
export function initHome(home: string): InitStep[] {
  const steps: InitStep[] = [];
  const existed = existsSync(home);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (existed) steps.push({ what: home, done: "kept" });
  else steps.push({ what: home, done: "created" });

  const key = join(home, "master.key");
  if (existsSync(key)) steps.push({ what: key, done: "kept" });
  else {
    createMasterKeyFile(key);
    steps.push({ what: key, done: "created" });
  }

  const config = join(home, "heel.yaml");
  if (existsSync(config)) steps.push({ what: config, done: "kept" });
  else {
    writeFileSync(config, STARTER_CONFIG, { mode: 0o600, flag: "wx" });
    steps.push({ what: config, done: "created" });
  }

  const rulesDir = join(home, "rules");
  const hasRules =
    existsSync(join(home, "org-rules.yaml")) ||
    (existsSync(rulesDir) && readdirSync(rulesDir).some((f) => f.endsWith(".yaml")));
  const rules = join(rulesDir, "owner.yaml");
  if (hasRules) steps.push({ what: rulesDir, done: "kept" });
  else {
    mkdirSync(rulesDir, { recursive: true, mode: 0o700 });
    writeFileSync(rules, STARTER_RULES, { mode: 0o600, flag: "wx" });
    steps.push({ what: rules, done: "created" });
  }
  return steps;
}

/** Pure: just the steps heel init did, for when it stops partway. */
export function initSteps(steps: readonly InitStep[]): string {
  return `\n${steps.map(stepLine).join("\n")}\n\n`;
}

/** Pure: what `heel init` prints after the steps. */
export function initSummary(
  home: string,
  steps: readonly InitStep[],
  /** Every command finds this home without an export: it's HEEL_HOME already, or the default. */
  homeFromEnv: boolean,
  /** The HTTPS addresses guided setup gave heel; null when it stays on this computer. */
  addresses: { approvals: string; agents: string } | null = null,
): string {
  const lines = ["", ...steps.map(stepLine), ""];
  if (steps.some((s) => s.what.endsWith("master.key") && s.done === "created")) {
    lines.push(
      "Back up master.key somewhere safe, off this machine. Without it, the credentials heel stores can't be read.",
      "",
    );
  }
  if (addresses !== null) {
    lines.push(
      `Approve at ${addresses.approvals}`,
      `Agents on your other machines connect at ${addresses.agents}/mcp`,
      "",
      "Add heel to an agent on any computer. It signs in with your passkey, so there's no token to copy:",
      `  Claude Code:  claude mcp add --transport http --scope user heel ${addresses.agents}/mcp`,
      "                then /mcp, pick heel, Authenticate",
      `  Codex:        codex mcp add heel --url ${addresses.agents}/mcp`,
      "                (if it doesn't open heel's sign-in page: codex mcp login heel)",
      "",
    );
  }
  lines.push("Next:");
  let n = 1;
  if (!homeFromEnv) {
    lines.push(
      `  ${n++}. Tell heel where its home is, in your shell profile so every terminal has it:`,
      `       export HEEL_HOME=${home}`,
    );
  }
  lines.push(
    `  ${n++}. Start heel in the background:      heel start   (heel logs -f to watch it)`,
    `  ${n++}. Enroll your passkey:               heel user enroll owner`,
  );
  if (addresses === null) {
    lines.push(
      "       and open the link it prints.",
      `  ${n++}. Add heel to Claude Code:           heel agent add claude-code --client claude-code`,
      "       (it puts the token in Claude Code's config; for other apps, leave out --client)",
    );
  } else {
    lines.push(
      "       and open the link it prints on your phone. Then turn on notifications on the page that follows.",
      `  ${n++}. Add heel to your agents, as above (or heel agent add <name> for a token)`,
    );
  }
  lines.push(
    `  ${n++}. Connect an account, or let your agent ask for one:`,
    "       gh auth token | heel connect github --as github --credential-stdin",
    "",
    "Watch it all live with heel tui. Your rules are in rules/owner.yaml: reads run, everything else asks you.",
    "",
  );
  return lines.join("\n");
}

/**
 * Where heel's home goes: --home, then HEEL_HOME, then the same default
 * every other command uses (`~/.heel` unless /var/lib/heel exists).
 */
export function chooseHome(
  flag: string | undefined,
  env: Record<string, string | undefined>,
): string {
  const raw = flag ?? env["HEEL_HOME"] ?? defaultHeelHome();
  const expanded = expandTilde(raw);
  if (isAbsolute(expanded)) return expanded;
  return resolve(expanded);
}

function expandTilde(path: string): string {
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

/** Asks once before writing, unless told yes. False means the person said no. */
export async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (await rl.question(`${question} [Y/n] `)).trim().toLowerCase();
    return answer === "" || answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

/**
 * Asks where the owner will approve from, in a terminal. A passkey
 * only works on the address it was made on, so this is settled before one
 * exists.
 */
export async function chooseApproveFrom(out: {
  write(text: string): unknown;
}): Promise<"this-computer" | "tailscale" | "cloudflare"> {
  if (!process.stdin.isTTY) return "this-computer";
  out.write(
    [
      "Where will you approve from?",
      "  1. This computer only (the approval page stays on 127.0.0.1)",
      "  2. Your phone and other devices, over Tailscale (needs Tailscale signed in here)",
      "  3. Anywhere, through a Cloudflare tunnel on your own domain (rerun with --hostname)",
      "",
    ].join("\n"),
  );
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (await rl.question("Choose 1, 2 or 3 [1] ")).trim();
    if (answer === "2") return "tailscale";
    if (answer === "3") return "cloudflare";
    return "this-computer";
  } finally {
    rl.close();
  }
}
