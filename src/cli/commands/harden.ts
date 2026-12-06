import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { existingTunnel } from "../cloudflare.ts";
import {
  type CliIo,
  CONFIG_OPTION,
  changedHeel,
  configFrom,
  EXIT,
  parseOrUsage,
  RefusedError,
  readAll,
  UsageError,
} from "../common.ts";
import { cloudflareApi } from "../harden/api.ts";
import { planHarden } from "../harden/plan.ts";
import { type HardenTarget, probeHarden } from "../harden/probe.ts";
import { done, errorPrefix, failed, lines, nextHint, paint } from "../style.ts";

/**
 * `heel harden`: optional, for a heel behind a Cloudflare tunnel. With a
 * Cloudflare API token used for this run only and never kept, it puts
 * Cloudflare Access in front of the approval page for the owner's email,
 * rate-limits it, and removes DNS names still pointing at heel's tunnel
 * that heel no longer serves. It shows the plan and asks before changing
 * anything, and a rerun changes nothing that's already right.
 */

export const TOKEN_PERMISSIONS = [
  "Account: Access: Apps and Policies: Edit",
  "Account: Access: Organizations, Identity Providers, and Groups: Edit",
  "Zone: Zone: Read",
  "Zone: Zone WAF: Edit",
  "Zone: DNS: Edit",
];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function readToken(io: CliIo): Promise<string> {
  let text: string;
  if (io.askSecret === undefined) {
    text = await readAll(io.stdin);
  } else {
    const answer = await io.askSecret(
      "Paste the Cloudflare API token (it won't show), then press Enter: ",
    );
    if (!answer.ok) throw new RefusedError(answer.message);
    text = answer.value;
  }
  const token = text.trim();
  if (token === "") throw new UsageError("heel harden read no Cloudflare API token");
  return token;
}

function targetFrom(io: CliIo, configFlag: string | undefined, email: string): HardenTarget {
  const config = configFrom(io, configFlag);
  const cloudflare = config.tunnel.cloudflare;
  if (cloudflare === null) {
    throw new RefusedError(
      "heel harden is for a heel behind a Cloudflare tunnel, and this one has none. Set one up with heel init --approve-from cloudflare --hostname <name>.",
    );
  }
  const tunnel = existingTunnel(readFileSync(cloudflare.config, "utf8"));
  if (tunnel === null) {
    throw new RefusedError(
      `${cloudflare.config} isn't a tunnel heel set up, so heel harden changed nothing.`,
    );
  }
  return {
    hostname: tunnel.hostname,
    agentHostname: tunnel.agentHostname,
    tunnelId: tunnel.tunnelId,
    email,
  };
}

export async function hardenCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseOrUsage(() =>
    parseArgs({
      args,
      options: { ...CONFIG_OPTION, email: { type: "string" }, yes: { type: "boolean" } },
    }),
  );
  const email = values.email ?? "";
  if (!EMAIL.test(email)) {
    throw new UsageError(
      "heel harden needs --email <address>: the one address Cloudflare Access lets in",
    );
  }
  const p = paint(io.color === true);
  const target = targetFrom(io, values.config, email);
  const err = (text: string) => io.stderr.write(`${errorPrefix(p)} ${text}\n`);
  io.stderr.write(
    lines(
      `heel harden needs a Cloudflare API token for ${target.hostname}'s account, used for this run only and never kept.`,
      "Make one at dash.cloudflare.com/profile/api-tokens (Create Custom Token) with:",
      ...TOKEN_PERMISSIONS.map((line) => `  ${line}`),
      "",
    ),
  );
  const api = cloudflareApi(await readToken(io), io.fetch ?? fetch);
  const probed = await probeHarden(api, target);
  if (!probed.ok) {
    err(probed.message);
    return EXIT.failed;
  }
  const plan = planHarden(probed.state, target);
  for (const line of plan.found) io.stdout.write(`  ${p.dim(`Already there: ${line}`)}\n`);
  if (plan.steps.length === 0) {
    io.stdout.write(`${done(p, `${target.hostname} is already hardened; nothing changed`)}\n`);
    return EXIT.ok;
  }
  for (const step of plan.steps) io.stdout.write(`  ${p.cyan("→")} ${step.title}\n`);
  if (values.yes !== true) {
    if (io.askYes === undefined) {
      throw new UsageError(
        "heel harden asks before changing anything; pass --yes to run it without a terminal",
      );
    }
    if (!(await io.askYes(`Make ${plan.steps.length} change(s) at Cloudflare?`))) {
      io.stderr.write("Nothing was changed.\n");
      return EXIT.ok;
    }
  }
  for (const step of plan.steps) {
    const result = await step.run(api);
    if (!result.ok) {
      io.stdout.write(`${failed(p, step.title)}\n`);
      err(`${result.message} The steps above it are done; run heel harden again to finish.`);
      return EXIT.failed;
    }
    io.stdout.write(`${done(p, step.title)}\n`);
  }
  io.stdout.write(
    lines(
      changedHeel(p, configFrom(io, values.config)),
      ...nextHint(p, ["heel status"]),
      p.dim(
        `Its Tunnel line should say the approval page is behind Cloudflare Access (${probed.state.team}).`,
      ),
    ),
  );
  return EXIT.ok;
}
