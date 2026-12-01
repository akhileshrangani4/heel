import { execFile } from "node:child_process";
import { setHeelRunEnv } from "./claude-settings.ts";
import type { ExecFn } from "./common.ts";
import { done, failed, type Paint, paint, warn } from "./style.ts";

/**
 * Adding heel to an agent app (`heel agent add|rotate --client`). For Claude
 * Code heel runs `claude mcp add` itself, so the token goes straight into
 * Claude Code's config: an agent setting heel up never sees it, and a careful
 * one can't burn it by hiding it from its own output.
 * The same token goes into Claude Code's user settings as `HEEL_TOKEN`, with
 * `HEEL_URL`, for `heel run` (claude-settings.ts).
 * Codex reads its token from an environment variable heel can't set, so for
 * Codex, and whenever running the command fails, heel prints what to run.
 */

/** The agent apps `--client` knows. */
export const AGENT_CLIENTS = ["claude-code", "codex"] as const;
export type AgentClient = (typeof AGENT_CLIENTS)[number];

export function isAgentClient(value: string): value is AgentClient {
  return (AGENT_CLIENTS as readonly string[]).includes(value);
}

/**
 * Pure: `claude mcp add`'s arguments. User scope, so heel is there in every
 * project, not only the directory the command ran in.
 */
export function claudeAddArgs(url: string, token: string): string[] {
  return [
    "mcp",
    "add",
    "--scope",
    "user",
    "--transport",
    "http",
    "heel",
    url,
    "--header",
    `Authorization: Bearer ${token}`,
  ];
}

/** Pure: how to add heel to an agent app by hand, as commands to run. */
export function addToClient(client: AgentClient, url: string, token: string): string {
  switch (client) {
    case "claude-code":
      return (
        "Add heel to Claude Code (then run /mcp, or restart, to load it):\n" +
        `  claude mcp add --scope user --transport http heel "${url}" --header "Authorization: Bearer ${token}"`
      );
    case "codex":
      return (
        "Add heel to Codex (keep HEEL_TOKEN set where Codex runs, for example in your shell profile):\n" +
        `  export HEEL_TOKEN=${token}\n` +
        `  codex mcp add heel --url "${url}" --bearer-token-env-var HEEL_TOKEN`
      );
  }
}

/**
 * What `--client` did: the text to print, whether that text shows the token,
 * and whether the token went into Claude Code's settings for `heel run`.
 */
export interface ClientResult {
  text: string;
  tokenShown: boolean;
  runEnvSet: boolean;
}

/** Pure: a program's output with any heel token in it masked, for an error line. */
export function maskTokens(text: string): string {
  return text.replace(/heel_[A-Za-z0-9_-]+/g, "heel_…");
}

/** Where heel is for this agent: its MCP URL, and the agent plane's address for heel run. */
export interface ClientTarget {
  mcpUrl: string;
  runUrl: string;
}

/**
 * Adds heel to the app. Claude Code, with a program runner: runs `claude mcp
 * add` and says what it changed, then (given Claude Code's settings file)
 * sets heel run's HEEL_TOKEN and HEEL_URL there, only once the MCP entry
 * holds the same token. `replace` (rotate) first removes the user-scope
 * entry the old token sits in. Anything else, or a failure: prints the
 * command, with the token, so the token isn't lost.
 */
export async function connectClient(
  client: AgentClient,
  target: ClientTarget,
  token: string,
  agentName: string,
  options: {
    /** Colour for the lines heel writes itself; plain when absent. */
    paint?: Paint;
    exec: ExecFn | undefined;
    replace: boolean;
    settingsPath: string | undefined;
    /** The agent whose HEEL_TOKEN the settings hold now; null when none heel knows. */
    heldBy: string | null;
  },
): Promise<ClientResult> {
  const p = options.paint ?? paint(false);
  const manual = manualSteps(client, target, token);
  if (client !== "claude-code" || options.exec === undefined) {
    return { text: manual, tokenShown: true, runEnvSet: false };
  }
  if (options.replace) await options.exec("claude", ["mcp", "remove", "heel", "--scope", "user"]);
  const added = await options.exec("claude", claudeAddArgs(target.mcpUrl, token));
  if (added.code !== 0) {
    return {
      text: `${failed(p, `heel couldn't add itself to Claude Code (${addFailure(added)}).`)}${replaceHint(added, agentName)}\n\n${manual}`,
      tokenShown: true,
      runEnvSet: false,
    };
  }
  const mcpText = done(
    p,
    "Added heel to Claude Code for every project. Run /mcp, or restart it, to load it.",
  );
  if (options.settingsPath === undefined) {
    return { text: mcpText, tokenShown: false, runEnvSet: false };
  }
  const run = runEnvStep(p, options.settingsPath, token, target.runUrl, agentName, options.heldBy);
  return { text: `${mcpText}\n${run.text}`, tokenShown: false, runEnvSet: run.set };
}

/** Pure: everything to do by hand; for Claude Code that includes heel run's two variables. */
function manualSteps(client: AgentClient, target: ClientTarget, token: string): string {
  const add = addToClient(client, target.mcpUrl, token);
  if (client !== "claude-code") return add;
  return (
    `${add}\n` +
    'For heel run, add these to "env" in Claude Code\'s settings (~/.claude/settings.json):\n' +
    `  "HEEL_TOKEN": "${token}",\n  "HEEL_URL": "${target.runUrl}"`
  );
}

/** Sets heel run's variables in Claude Code's settings, and the lines that say so. */
function runEnvStep(
  p: Paint,
  settingsPath: string,
  token: string,
  runUrl: string,
  agentName: string,
  heldBy: string | null,
): { text: string; set: boolean } {
  const set = setHeelRunEnv(settingsPath, { token, url: runUrl });
  if (!set.ok) {
    return {
      text:
        `${failed(p, `heel couldn't set HEEL_TOKEN and HEEL_URL for heel run (${set.message}).`)}\n` +
        `  ${p.dim("Fix that file, then:")} heel agent rotate ${agentName} --client claude-code`,
      set: false,
    };
  }
  const replaced = replacedLine(p, set.replaced, heldBy, agentName);
  return {
    text: done(
      p,
      `Set HEEL_TOKEN and HEEL_URL (${runUrl}) for heel run in ${settingsPath}, so Claude Code's commands reach heel as "${agentName}".${replaced}`,
    ),
    set: true,
  };
}

/** Pure: a word when the settings held some other agent's token, or one heel doesn't know. */
function replacedLine(
  p: Paint,
  replaced: boolean,
  heldBy: string | null,
  agentName: string,
): string {
  if (!replaced || heldBy === agentName) return "";
  if (heldBy === null) {
    return `\n${warn(p, "It replaced a HEEL_TOKEN heel doesn't know (another heel's, or an old one).")}`;
  }
  return `\n${warn(p, `It replaced the token of "${heldBy}", which Claude Code's commands ran as until now.`)}`;
}

/** Why `claude mcp add` failed, in its own first line with any token masked. */
function addFailure(added: { code: number; output: string }): string {
  if (added.code === 127) return "the claude command isn't on this PATH";
  return maskTokens(added.output).trim().split("\n")[0] ?? `claude exited ${added.code}`;
}

function replaceHint(added: { output: string }, agentName: string): string {
  if (/already exists/i.test(added.output)) {
    return (
      "\nTo replace that entry instead: claude mcp remove heel --scope user, then\n" +
      `heel agent rotate ${agentName} --client claude-code`
    );
  }
  return "";
}

/** Runs a program without a shell, for `CliIo.exec`. 127 when it isn't installed. */
export const runProgram: ExecFn = (command, args) =>
  new Promise((resolve) => {
    execFile(command, [...args], { timeout: 60_000 }, (error, stdout, stderr) => {
      const output = `${stdout}${stderr}`;
      if (error === null) {
        resolve({ code: 0, output, stdout });
      } else if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        resolve({ code: 127, output, stdout });
      } else if (typeof error.code === "number") {
        resolve({ code: error.code, output, stdout });
      } else {
        resolve({ code: 1, output, stdout });
      }
    });
  });
