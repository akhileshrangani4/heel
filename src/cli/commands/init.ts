import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { defaultHeelHome } from "../../config/load.ts";
import type { ApproveFrom, PublicAddresses } from "../approve-from.ts";
import { asMeFlag } from "../as-me.ts";
import { type CliIo, EXIT, parseOrUsage, stderrPaint, UsageError } from "../common.ts";
import { type InitStep, touched } from "../init.ts";
import { paint } from "../style.ts";

/** `heel init`: a home, a master key, a small heel.yaml and starter rules (src/cli/init.ts). */
export async function initCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: {
        home: { type: "string" },
        yes: { type: "boolean", short: "y" },
        "approve-from": { type: "string" },
        hostname: { type: "string" },
        "agent-hostname": { type: "string" },
        "no-agent-hostname": { type: "boolean" },
        "new-address": { type: "boolean" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  const { chooseHome, confirm, initHome, chooseApproveFrom } = await import("../init.ts");
  const screen = await import("../init-screen.ts");
  const p = paint(io.color === true);
  const {
    addressProblem,
    configuredAddresses,
    APPROVE_FROM,
    isApproveFrom,
    listenPorts,
    passkeyCheck,
    sameAddress,
    writeAddresses,
  } = await import("../approve-from.ts");
  const { setUpTailscale } = await import("../tailscale.ts");
  const flag = values["approve-from"];
  if (flag !== undefined && !isApproveFrom(flag)) {
    throw new UsageError(`--approve-from is one of ${APPROVE_FROM.join(", ")}`);
  }
  const addAgents = values["agent-hostname"] !== undefined;
  const dropAgents = values["no-agent-hostname"] === true;
  if (
    (values.hostname !== undefined || addAgents || dropAgents) &&
    flag !== "cloudflare" &&
    flag !== undefined
  ) {
    throw new UsageError(
      "--hostname, --agent-hostname and --no-agent-hostname go with --approve-from cloudflare",
    );
  }
  if (addAgents && dropAgents) {
    throw new UsageError(
      "--agent-hostname adds the agents' address and --no-agent-hostname removes it: pass one",
    );
  }
  const home = chooseHome(values.home, io.env);
  const fromEnv = values.home === undefined && io.env["HEEL_HOME"] !== undefined;
  if (values.yes !== true) {
    if (!process.stdin.isTTY) {
      throw new UsageError(
        "heel init asks before writing; pass --yes to run it without a terminal",
      );
    }
    if (
      !(await confirm(`Set up heel in ${home}? Files already there are kept.`, stderrPaint(io)))
    ) {
      io.stderr.write("Nothing was written.\n");
      return EXIT.ok;
    }
  }
  // Where the owner approves from: asked in a terminal, this computer under --yes.
  const ask = async (): Promise<ApproveFrom> => {
    if (values.yes === true) return "this-computer";
    return chooseApproveFrom(io.stderr, stderrPaint(io));
  };
  const approveFrom = flag ?? (await ask());
  // A passkey made at the old address stops working at a new one, unless --new-address accepts that.
  const databasePath = join(home, "heel.db");
  const steps = initHome(home);
  const configPath = join(home, "heel.yaml");
  const approvalsBefore = configuredAddresses(readFileSync(configPath, "utf8")).approvals;
  const orphaned = (want: PublicAddresses): string | null => {
    if (values["new-address"] === true) return null;
    const check = passkeyCheck(databasePath, want, approvalsBefore);
    if (check.ok) return null;
    return check.message;
  };
  // A move: the approval address changed, and heel knows a passkey was made elsewhere.
  const movedTo = (addresses: PublicAddresses | null): string | null => {
    if (addresses === null || sameAddress(approvalsBefore, addresses.approvals)) return null;
    const check = passkeyCheck(databasePath, addresses, approvalsBefore);
    if (check.ok || check.code !== "passkey_elsewhere") return null;
    return addresses.approvals;
  };
  // Every command finds the default home on its own; only another folder needs HEEL_HOME.
  const found = fromEnv || home === io.env["HEEL_HOME"] || home === defaultHeelHome();
  const initSteps = (done: InitStep[], failed: string) => screen.initSteps(home, done, failed, p);
  const initSummary = (
    addresses: PublicAddresses | null,
    tunnel: { cloudflare: boolean; restart: boolean },
  ) => {
    const asMe = asMeFlag(io);
    const input = { homeFromEnv: found, addresses, moved: movedTo(addresses), asMe, ...tunnel };
    return screen.initSummary(home, steps, input, p);
  };
  if (approveFrom === "cloudflare") {
    const { initCloudflare } = await import("../cloudflare-init.ts");
    const set = await initCloudflare(io, {
      home,
      configPath,
      steps,
      flags: {
        hostname: values.hostname,
        agentHostname: values["agent-hostname"],
        noAgentHostname: dropAgents,
      },
      ...(values.yes !== true && io.askYes !== undefined && { askYes: io.askYes }),
      // Checked before cloudflared changes anything: heel.yaml's addresses, and a passkey it would orphan.
      precheck: (want) => addressProblem(configPath, want) ?? orphaned(want),
    });
    if (!set.ok) {
      io.stdout.write(initSteps(steps, "Cloudflare tunnel"));
      io.stderr.write(`heel: ${set.message}\n`);
      return EXIT.failed;
    }
    if (set.note !== null) io.stderr.write(`heel: ${set.note}\n`);
    io.stdout.write(initSummary(set.addresses, { cloudflare: true, restart: set.restart }));
    return EXIT.ok;
  }
  let addresses: PublicAddresses | null = null;
  if (approveFrom === "tailscale") {
    const ports = listenPorts(readFileSync(configPath, "utf8"));
    if (io.exec === undefined) {
      io.stderr.write(
        `Run these, then set public_url and agent_public_url in ${configPath}:\n` +
          `  tailscale serve --bg --https=443 http://127.0.0.1:${ports.human}\n` +
          `  tailscale serve --bg --https=8443 http://127.0.0.1:${ports.agent}\n`,
      );
    } else {
      const set = await setUpTailscale(io.exec, ports, {
        // Checked before Tailscale changes anything: heel.yaml's addresses, and a passkey it would orphan.
        precheck: (want) => addressProblem(configPath, want) ?? orphaned(want),
        // Addresses heel.yaml already has keep their ports.
        configured: configuredAddresses(readFileSync(configPath, "utf8")),
        configPath,
      });
      if (!set.ok) {
        // What was done, and the problem: no next steps, so nobody enrolls on the wrong address.
        io.stdout.write(initSteps(steps, "Tailscale"));
        io.stderr.write(`heel: ${set.message}\n`);
        return EXIT.failed;
      }
      addresses = set.addresses;
      if (addresses !== null) {
        const written = writeAddresses(configPath, addresses);
        if (!written.ok) {
          io.stderr.write(`heel: ${written.message}\n`);
          return EXIT.failed;
        }
        if (written.changed) touched(steps, configPath);
      }
      if (set.note !== undefined) io.stderr.write(`heel: ${set.note}\n`);
    }
  }
  io.stdout.write(initSummary(addresses, { cloudflare: false, restart: false }));
  return EXIT.ok;
}
