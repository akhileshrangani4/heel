import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { defaultHeelHome } from "../config/load.ts";
import { createMasterKeyFile } from "../vault/key.ts";
import type { Paint } from "./style.ts";

/**
 * `heel init`: everything a first `heel serve` needs, in one
 * place, without overwriting anything that's already there: the home
 * directory, the master key, a small heel.yaml, and starter rules.
 * init-screen.ts prints what it did and the next commands to run.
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
  /** `updated`: a file heel init found and then changed, like heel.yaml getting addresses. */
  done: "created" | "kept" | "updated";
}

/** Records that this run wrote `what`: a kept step becomes updated, and one not in `steps` is added as created. */
export function touched(steps: InitStep[], what: string): void {
  const step = steps.find((s) => s.what === what);
  if (step === undefined) steps.push({ what, done: "created" });
  else if (step.done === "kept") step.done = "updated";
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
/** `p`: stderr's colours (common.ts stderrPaint), since prompts go there. */
export async function confirm(question: string, p: Paint): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const asked = `  ${p.cyan("?")} ${p.bold(question)} ${p.dim("[Y/n]")} `;
    const answer = (await rl.question(asked)).trim().toLowerCase();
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
export async function chooseApproveFrom(
  out: { write(text: string): unknown },
  p: Paint,
): Promise<"this-computer" | "tailscale" | "cloudflare"> {
  if (!process.stdin.isTTY) return "this-computer";
  out.write(
    [
      "",
      `  ${p.cyan("?")} ${p.bold("Where will you approve from?")}`,
      `    ${p.cyan("1")}  This computer`,
      `    ${p.cyan("2")}  Your phone, over Tailscale`,
      `    ${p.cyan("3")}  Anywhere, through Cloudflare ${p.dim("(needs --hostname)")}`,
      "",
    ].join("\n"),
  );
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (await rl.question(`    ${p.dim("Pick 1, 2 or 3 [1]")} `)).trim();
    if (answer === "2") return "tailscale";
    if (answer === "3") return "cloudflare";
    return "this-computer";
  } finally {
    rl.close();
  }
}
