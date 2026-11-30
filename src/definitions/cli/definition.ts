import { realpath } from "node:fs/promises";
import { sep } from "node:path";
import { z } from "zod";
import type { Call } from "../../core/call.ts";
import type { StateCheck } from "../../core/rules/compile.ts";
import type {
  Definition,
  HardDenyReason,
  NormalizeContext,
  Normalized,
} from "../../gateway/pipeline/ports.ts";
import type { SandboxProcess, SandboxRunOptions } from "../../runner/run.ts";
import {
  type CredentialInjection,
  DEFAULT_LIMITS,
  type SandboxHost,
  type SandboxNetwork,
  type SandboxSpec,
} from "../../runner/spec.ts";
import type { AccountRecord } from "../../store/directory.ts";
import type { PauseTarget } from "../../store/pauses.ts";
import type { Vault } from "../../vault/vault.ts";
import { accountToken } from "../api-deps.ts";
import { deliveryRefusedMessage } from "../credential-delivery.ts";
import { isMergeAction } from "../github/writes.ts";
import type { FetchFn } from "../sign-in.ts";
import { credentialSpec } from "./credential-spec.ts";
import { mergeChecksPass, pinMerge } from "./gh-merge.ts";
import { normalizeCliArgv } from "./index.ts";
import { cliCredentialDelivery, cliSettings } from "./settings.ts";
import type { CliRefusal } from "./types.ts";

/** What an agent is told when heel run's directory isn't one of its workdirs. */
const WORKDIR_HINT =
  "This directory isn't one of your workdirs for heel run. To ask for it, call heel_propose_rules " +
  "with workdirs: [{ path, why }]; your owner adds it with a passkey. A new proposal replaces your " +
  "earlier one that's still waiting, so include anything from it you still need.";

/**
 * The definition for a CLI account: `heel run`
 * sends a command line and the directory it runs in; heel normalizes it,
 * the rules decide, and an allowed command runs under bubblewrap with the
 * account's credential, which the agent never sees.
 *
 * - The command must be the account's own (`argv[0]` is its command name),
 *   and heel runs the binary the operator configured, never one from PATH.
 * - The directory must sit inside one of the agent's work roots, after
 *   symlinks are resolved; only that root is writable in the sandbox.
 * - Refusals from normalization are hard denies, checked before any rule
 *   (I-31): printing a credential is `credential_exposure`; an unparseable
 *   command, an endpoint redirect, or running repo code is `unsupported`.
 * - Network goes only through heel's egress proxy, to the account's hosts.
 * - `gh` never holds its token: `GH_TOKEN` is an inert placeholder, and
 *   heel's egress proxy puts the real token in the `Authorization` header of
 *   requests to GitHub's own hosts that the account's egress allows. Another
 *   CLI with credential hosts
 *   gets the same: a placeholder in its credential variable (and, for npm,
 *   in the user config heel writes), the credential added on the wire.
 * - A CLI whose credential would go into its environment, without the
 *   operator having chosen that, is refused before any rule
 *   (`credential_delivery`), with the fix in the answer.
 * - Only the `/run` surface reaches it; an MCP call naming the account is
 *   refused.
 * - `gh pr merge` is pinned to the pull request's head commit (see
 *   `gh-merge.ts`). A merge heel can't pin (no PR number or repo) is refused.
 * - How the credential reaches each CLI is in `credential-spec.ts`.
 */

export const CliArgsSchema = z.strictObject({
  argv: z.array(z.string().max(65_536)).min(1).max(4_096),
  /** Absolute; the route resolves it before the pipeline sees it. */
  cwd: z.string().startsWith("/"),
});

/**
 * The arguments as heel runs them: what the agent sent, plus `base` on a
 * `gh pr merge`, read from GitHub, so a rule can match `args.base: main` as
 * it does for the GitHub service. An agent can't send `base` itself, since
 * its input is checked against the strict CliArgsSchema.
 */
const CliRunArgsSchema = CliArgsSchema.extend({ base: z.string().optional() });

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** Set when heel stopped the program (a limit, an abort) or never started it. */
  stopped?: "time" | "output" | "aborted" | "workdir_moved" | "sandbox_error";
}

export type StartSandboxed = (
  host: SandboxHost,
  spec: SandboxSpec,
  options?: SandboxRunOptions,
) => Promise<SandboxProcess>;

export interface CliDeps {
  vault: Vault;
  /** The host's sandbox facts; null where bubblewrap isn't usable, so every command is refused. */
  sandbox: SandboxHost | null;
  start: StartSandboxed;
  /** The agent's work roots in an org, as stored. */
  workRoots(orgId: string, agentId: string): readonly string[];
  /** For the GitHub reads `gh pr merge` needs. */
  fetch: FetchFn;
  /**
   * Whether a pause now covers this call's agent, owner, account or provider.
   * heel's egress proxy asks before every request it adds the credential to,
   * so a pause stops a command that is already running. Absent: never paused.
   */
  paused?: (target: PauseTarget) => boolean;
}

function refusalReason(refusals: readonly CliRefusal[]): HardDenyReason | null {
  if (refusals.length === 0) return null;
  if (refusals.some((r) => r.kind === "prints_credentials")) return "credential_exposure";
  return "unsupported";
}

/** A merge that lands automation is its own action, so a rule allowing ordinary merges doesn't reach it. */
function callAction(mergePersistence: boolean, action: string | undefined): string | undefined {
  if (mergePersistence) return "github.workflow.merge";
  return action;
}

/** The work root holding `dir`, both already resolved; null when none does. */
export function rootHolding(roots: readonly string[], dir: string): string | null {
  for (const root of roots) {
    if (dir === root || dir.startsWith(asPrefix(root))) return root;
  }
  return null;
}

function asPrefix(root: string): string {
  if (root.endsWith(sep)) return root;
  return `${root}${sep}`;
}

async function resolved(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

async function collect(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

export function cliDefinition(account: AccountRecord, deps: CliDeps): Definition | null {
  const settings = cliSettings(account.settings);
  // Without the sandbox there's no definition, so every command is denied.
  if (settings === null || deps.sandbox === null) return null;
  // kubectl reads its credential from a file the command can be pointed at (see `cliAccountSettings`).
  if (settings.command === "kubectl") return null;
  const sandbox = deps.sandbox;
  const credential = () => accountToken(deps, account);

  /**
   * The agent's roots that are still what was configured. Roots are stored
   * resolved, so one whose path now resolves elsewhere (a parent renamed, a
   * symlink put in its place) is skipped: otherwise the agent could point
   * its writable root at heel's own state.
   */
  async function liveRoots(agentId: string): Promise<string[]> {
    const roots = deps.workRoots(account.orgId, agentId);
    const now = await Promise.all(roots.map((root) => resolved(root)));
    return roots.filter((root, i) => now[i] === root);
  }

  async function liveRootHolding(agentId: string, dir: string | null): Promise<string | null> {
    if (dir === null) return null;
    return rootHolding(await liveRoots(agentId), dir);
  }

  return {
    async normalize(base: Call, ctx: NormalizeContext): Promise<Normalized> {
      // Only `heel run` reaches a CLI account, so a rule keyed on `surface: cli` sees every command.
      if (base.surface !== "cli") return { ok: false, reason: "unsupported" };
      // Refused, or (a hand-edited row) no way to deliver it at all: `credentialSpec` would throw at execute.
      const delivery = cliCredentialDelivery(settings);
      if (delivery !== "proxy" && delivery !== "env") {
        return {
          ok: false,
          reason: "credential_delivery",
          detail: deliveryRefusedMessage(account.alias, "cli"),
        };
      }
      const parsed = CliArgsSchema.safeParse(base.args);
      if (!parsed.success) return { ok: false, reason: "unsupported" };
      const { argv, cwd } = parsed.data;
      if (argv[0] !== settings.command) return { ok: false, reason: "unsupported" };
      const dir = await resolved(cwd);
      if (dir === null || rootHolding(await liveRoots(base.agentId), dir) === null) {
        return { ok: false, reason: "workdir_not_allowed", detail: WORKDIR_HINT };
      }
      // Paths into the sandbox's own files (credential files, the egress socket, /proc).
      if (argv.slice(1).some(namesSandboxInternals)) return { ok: false, reason: "unsupported" };
      const normalized = normalizeCliArgv(argv as [string, ...string[]]);
      const refused = refusalReason(normalized.refusals);
      if (refused !== null) return { ok: false, reason: refused };
      // Without -R, gh reads the repo from the checkout's git remotes, which rules can't see.
      if (normalized.takesRepo === true && normalized.repo === undefined) {
        return { ok: false, reason: "unsupported" };
      }
      let cli = normalized.cli;
      let runArgv = argv;
      let targets: string[] | undefined;
      let mergeBase: string | undefined;
      let mergePersistence = false;
      if (settings.command === "gh" && normalized.action === "github.merge") {
        const pinned = await pinMerge(normalized, argv, credential, deps.fetch, ctx.signal);
        if (!pinned.ok) return pinned;
        ({ cli, argv: runArgv, targets, base: mergeBase } = pinned);
        if (pinned.persistence) mergePersistence = true;
      }
      const tool = [cli.command, cli.verb, cli.subcommand].filter((p) => p !== undefined).join(" ");
      const action = callAction(mergePersistence, normalized.action);
      return {
        ok: true,
        call: {
          ...base,
          tool,
          // What runs: the resolved directory, so a symlink swapped after the decision can't move it.
          args: {
            argv: runArgv,
            cwd: dir,
            ...(mergeBase !== undefined && { base: mergeBase }),
          },
          cli,
          items: 1,
          ...(targets !== undefined && { targets }),
          ...(action !== undefined && { action }),
          ...(normalized.kind !== undefined && { kind: normalized.kind }),
          ...(normalized.repo !== undefined && { repo: normalized.repo }),
          ...((normalized.persistence === true || mergePersistence) && { persistence: true }),
        },
      };
    },

    // The sandbox's own wall-time limit, not the pipeline's 60-second upstream deadline.
    executeTimeoutMs: DEFAULT_LIMITS.wallTimeMs + 30_000,

    async stateCheck(check: StateCheck, call: Call, signal: AbortSignal): Promise<"pass" | "fail"> {
      if (check !== "checks" || settings.command !== "gh" || !isMergeAction(call.action)) {
        return "fail";
      }
      return mergeChecksPass(call, credential, deps.fetch, signal);
    },

    async execute(call, signal): Promise<CliResult> {
      const { argv, cwd } = CliRunArgsSchema.parse(call.args);
      const dir = await resolved(cwd);
      const workRoot = await liveRootHolding(call.agentId, dir);
      if (dir === null || workRoot === null || dir !== cwd) {
        // Nothing ran; the result says so rather than leaving the outcome unknown.
        return notRun("workdir_moved", "the working directory moved after the decision");
      }
      const target: PauseTarget = {
        orgId: call.orgId,
        agentId: call.agentId,
        ownerId: call.ownerId,
        account: call.account,
        provider: call.provider,
      };
      // Read for each request the proxy injects into; a pause since the decision stops it.
      const current = async (): Promise<string> => {
        if (deps.paused?.(target) === true) throw new Error("paused");
        return credential();
      };
      const { inject, ...spec } = credentialSpec(
        settings,
        await credential(),
        current,
        call.repo,
        account.alias,
      );
      // On macOS any program of heel's user could read it there (runner/seatbelt-plan.ts).
      if (sandbox.kind === "seatbelt" && Object.keys(spec.secretEnv ?? {}).length > 0) {
        return notRun("sandbox_error", ENV_REFUSED_ON_MACOS);
      }
      const process = await deps.start(
        sandbox,
        {
          binary: settings.bin,
          args: argv.slice(1),
          workRoot,
          cwd: dir,
          ...spec,
          // No /proc: a credential in the environment can't be read back as a file.
          proc: false,
          network: cliNetwork(settings.egress, inject),
        },
        { signal },
      );
      const [stdout, stderr, outcome] = await Promise.all([
        collect(process.stdout),
        collect(process.stderr),
        process.done,
      ]);
      switch (outcome.kind) {
        case "exited":
          return { exitCode: outcome.code, stdout, stderr };
        case "limit":
          return { exitCode: 137, stdout, stderr, stopped: outcome.limit };
        case "aborted":
          return { exitCode: 130, stdout, stderr, stopped: "aborted" };
        case "sandbox_error":
          return notRun("sandbox_error", "the sandbox didn't start");
      }
    },
  };
}

const ENV_REFUSED_ON_MACOS =
  "on macOS heel doesn't put a credential in a program's environment; reconnect this CLI with --credential-host";

function notRun(stopped: "workdir_moved" | "sandbox_error", detail: string): CliResult {
  return { exitCode: 70, stdout: "", stderr: `heel: ${detail}\n`, stopped };
}

/**
 * A path into the sandbox's own files: `/proc`, `/dev/fd`, `/heel` (credential
 * files and the egress socket), however it is written (`--from-file=x=/heel/…`,
 * `@/proc/…`, `../../proc/…`).
 */
export function namesSandboxInternals(arg: string): boolean {
  return /(^|[=@:,]|\/)(\.\.\/)*\/?(proc|heel|dev\/fd|dev\/std(in|out|err))(\/|$)/.test(arg);
}

function cliNetwork(
  egress: readonly string[],
  inject: CredentialInjection | undefined,
): SandboxNetwork {
  if (egress.length === 0) return { kind: "none" };
  return { kind: "egress", allow: egress, ...(inject !== undefined && { inject }) };
}
