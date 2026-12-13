import { configuredAddresses, listenPorts } from "../approve-from.ts";
import { done, failed, fields, lines, nextHint, type Paint, warn } from "../style.ts";
import { heelBin, type Layout, SUDO } from "./layout.ts";
import type { InstallSystem } from "./system.ts";

/** What heel install checked at the end, for real; null for what it couldn't check. */
export interface InstallChecks {
  /** heel's process runs as heel's user. */
  runsAs: boolean | null;
  /** The owner can't list heel's home; null when there's no owner (root logged in directly). */
  ownerLockedOut: boolean | null;
  approvals: string;
}

/** Pure: whether `ps -A -o user= -o args=` shows heel serving from the install, as `user` and nobody else. */
export function servesAs(ps: string, layout: Layout): boolean | null {
  const serving = ps
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((cols) =>
      cols
        .slice(1)
        .join(" ")
        .includes(`${heelBin(layout)} serve`),
    );
  if (serving.length === 0) return null;
  return serving.every((cols) => cols[0] === layout.user);
}

export async function checkInstall(
  sys: InstallSystem,
  layout: Layout,
  owner: string | null,
): Promise<InstallChecks> {
  const ps = await sys.run(layout.bin.ps, ["-A", "-o", "user=", "-o", "args="]);
  let runsAs: boolean | null = null;
  if (ps.code === 0) runsAs = servesAs(ps.output, layout);
  let ownerLockedOut: boolean | null = null;
  if (owner !== null) {
    const listed = await sys.run(SUDO, ["-u", owner, layout.bin.ls, layout.home], { cwd: "/" });
    ownerLockedOut = listed.code !== 0;
  }
  const config = sys.readText(`${layout.home}/heel.yaml`);
  const approvals =
    configuredAddresses(config).approvals ?? `http://localhost:${listenPorts(config).human}`;
  return { runsAs, ownerLockedOut, approvals };
}

function otherLines(p: Paint, other: string | null): string[] {
  if (other === null) return [];
  return [`  ${warn(p, other)}`];
}

function check(p: Paint, value: boolean | null, yes: string, no: string, unknown: string): string {
  if (value === true) return done(p, yes);
  if (value === false) return failed(p, no);
  return warn(p, unknown);
}

/**
 * Pure: the closing screen: what's true now, and what to do next.
 * `other` says which heel ran this and how to remove it, when it isn't the
 * one on the PATH (launcher.ts).
 */
export function installScreen(
  p: Paint,
  layout: Layout,
  input: { checks: InstallChecks; isNew: boolean; changed: number; other: string | null },
): string {
  const { checks } = input;
  const { user, home } = layout;
  let headline = "heel runs as its own user";
  if (input.changed === 0) headline = "heel already runs as its own user; nothing needed changing";
  // The person's own heel runs these as heel's user (src/cli/escalate), so they read as typed.
  const asks = p.dim(`heel asks for your password, then runs it as ${user}`);
  let next = ["heel status", asks];
  if (input.isNew) {
    next = [
      "heel user enroll owner",
      asks,
      p.dim("then open the link it prints, or scan its QR code, to make your passkey"),
      "heel agent add claude-code --client claude-code",
      p.dim("adds heel to Claude Code with its token; for Codex, --client codex"),
    ];
  }
  return lines(
    "",
    `  ${p.badge(" heel ")}  ${p.bold(headline)}`,
    "",
    `  ${check(p, checks.runsAs, `Runs as ${user}`, `heel isn't running as ${user}`, `Not checked: no heel serve process found`)}`,
    `  ${check(
      p,
      checks.ownerLockedOut,
      `Your user can't read ${home}, so neither can your agents`,
      `Your user can read ${home}: check its owner and mode (700)`,
      "Not checked: no login user to check with (run heel install with sudo)",
    )}`,
    ...otherLines(p, input.other),
    "",
    ...fields(p, [
      ["Approve at", checks.approvals],
      ["Data", home],
      ["Log", `${home}/logs/heel.log`],
    ]),
    "",
    ...nextHint(p, next),
    "",
  );
}

/**
 * Pure: the closing line when heel was already installed, as for `heel
 * update`: one line when all is well, and only the checks that failed when
 * it isn't. Steps beyond the routine ones (Step.routine) have already said so.
 */
export function rerunScreen(
  p: Paint,
  layout: Layout,
  input: {
    checks: InstallChecks;
    /** The version /opt/heel had before. */
    from: string | null;
    version: string;
    changed: number;
    other: string | null;
  },
): string {
  const { checks } = input;
  const { user, home } = layout;
  let headline = `heel ${input.version} runs as ${user}.`;
  if (input.from !== null && input.from !== input.version) {
    headline = `Updated heel from ${input.from} to ${input.version}.`;
  }
  if (input.changed === 0) headline = `heel ${input.version} is up to date. Nothing changed.`;
  const problems: string[] = [];
  if (checks.runsAs === false) problems.push(failed(p, `heel isn't running as ${user}`));
  if (checks.ownerLockedOut === false) {
    problems.push(failed(p, `Your user can read ${home}: check its owner and mode (700)`));
  }
  const other: string[] = [];
  if (input.other !== null) other.push(warn(p, input.other));
  if (problems.length > 0) return lines(...problems, ...other, "");
  return lines(done(p, headline), ...other, "");
}
