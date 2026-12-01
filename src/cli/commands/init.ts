import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseDocument } from "yaml";
import { defaultHeelHome } from "../../config/load.ts";
import type { Failure } from "../../util/result.ts";
import type { ApproveFrom, PublicAddresses } from "../approve-from.ts";
import { type CliIo, EXIT, parseOrUsage, stderrPaint, UsageError } from "../common.ts";
import { type InitStep, touched } from "../init.ts";
import { paint } from "../style.ts";

function cloudflareFailure(set: { ok: true } | Failure<string>): string {
  if (set.ok) return "cloudflared gave no tunnel";
  return set.message;
}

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
    passkeyProblem,
    writeAddresses,
  } = await import("../approve-from.ts");
  const { agentHostnameFor, sameParent, isHostname, setUpCloudflare, writeTunnelConfig } =
    await import("../cloudflare.ts");
  const { setUpTailscale } = await import("../tailscale.ts");
  const flag = values["approve-from"];
  if (flag !== undefined && !isApproveFrom(flag)) {
    throw new UsageError(`--approve-from is one of ${APPROVE_FROM.join(", ")}`);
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
  if (
    (values.hostname !== undefined || values["agent-hostname"] !== undefined) &&
    flag !== "cloudflare" &&
    flag !== undefined
  ) {
    throw new UsageError("--hostname and --agent-hostname go with --approve-from cloudflare");
  }
  // Where the owner approves from: asked in a terminal, this computer under --yes.
  const ask = async (): Promise<ApproveFrom> => {
    if (values.yes === true) return "this-computer";
    return chooseApproveFrom(io.stderr, stderrPaint(io));
  };
  const approveFrom = flag ?? (await ask());
  // A passkey made at the old address stops working at a new one, unless --new-address accepts that.
  const databasePath = join(home, "heel.db");
  const orphaned = (want: PublicAddresses): string | null => {
    if (values["new-address"] === true) return null;
    return passkeyProblem(databasePath, want);
  };
  // Where heel moved to with --new-address, leaving a passkey made elsewhere: the summary says so.
  const movedTo = (want: PublicAddresses): string | null => {
    if (values["new-address"] !== true || passkeyProblem(databasePath, want) === null) return null;
    return want.approvals;
  };
  const steps = initHome(home);
  const configPath = join(home, "heel.yaml");
  const initSteps = (done: InitStep[], failed: string) => screen.initSteps(home, done, failed, p);
  const initSummary = (found: boolean, addresses: PublicAddresses | null) => {
    let moved: string | null = null;
    if (addresses !== null) moved = movedTo(addresses);
    return screen.initSummary(home, steps, found, addresses, moved, p);
  };
  let addresses: { approvals: string; agents: string } | null = null;
  if (approveFrom === "cloudflare") {
    const hostname = values.hostname?.toLowerCase();
    if (hostname === undefined || !isHostname(hostname)) {
      throw new UsageError(
        "--approve-from cloudflare needs --hostname, the address on your Cloudflare domain to approve at, like heel.example.com",
      );
    }
    const agentHostname = (
      values["agent-hostname"] ??
      agentHostnameFor(hostname) ??
      ""
    ).toLowerCase();
    if (agentHostname === "") {
      throw new UsageError(
        `--hostname ${hostname} is a bare domain: use a name under it, like heel.${hostname}, so the agent plane can sit beside it`,
      );
    }
    if (!isHostname(agentHostname) || !sameParent(hostname, agentHostname)) {
      throw new UsageError(
        "--agent-hostname must sit beside --hostname under the same parent domain, like heel.example.com and heel-agents.example.com",
      );
    }
    const ports = listenPorts(readFileSync(configPath, "utf8"));
    if (io.exec === undefined) {
      throw new UsageError(
        "heel init --approve-from cloudflare runs cloudflared, which this heel can't",
      );
    }
    // Checked before cloudflared creates anything: heel.yaml's addresses, and a passkey it would orphan.
    const want = { approvals: `https://${hostname}`, agents: `https://${agentHostname}` };
    const blocked = addressProblem(configPath, want) ?? orphaned(want);
    if (blocked !== null) {
      io.stdout.write(initSteps(steps, "Cloudflare tunnel"));
      io.stderr.write(`heel: ${blocked}\n`);
      return EXIT.failed;
    }
    // Already set up for these hostnames: nothing to make again.
    const existing = parseDocument(readFileSync(configPath, "utf8"));
    if (
      existing.getIn(["tunnel", "cloudflare", "config"]) !== undefined &&
      String(existing.get("public_url") ?? "").replace(/\/$/, "") === want.approvals &&
      String(existing.get("agent_public_url") ?? "").replace(/\/$/, "") === want.agents
    ) {
      io.stdout.write(
        initSummary(fromEnv || home === io.env["HEEL_HOME"] || home === defaultHeelHome(), want),
      );
      return EXIT.ok;
    }
    // cloudflared won't make the folder its credentials go in.
    mkdirSync(join(home, "cloudflared"), { recursive: true, mode: 0o700 });
    const set = await setUpCloudflare(io.exec, {
      home,
      hostname,
      agentHostname,
      ports,
      loggedIn: [
        io.env["TUNNEL_ORIGIN_CERT"],
        join(homedir(), ".cloudflared", "cert.pem"),
        join(homedir(), ".cloudflare-warp", "cert.pem"),
        "/etc/cloudflared/cert.pem",
      ].some((path) => path !== undefined && existsSync(path)),
      suffix: randomBytes(3).toString("hex"),
    });
    if (!set.ok || set.addresses === null || set.config === undefined) {
      io.stdout.write(initSteps(steps, "Cloudflare tunnel"));
      io.stderr.write(`heel: ${cloudflareFailure(set)}\n`);
      return EXIT.failed;
    }
    const written = writeAddresses(configPath, set.addresses);
    if (!written.ok) {
      io.stderr.write(`heel: ${written.message}\n`);
      return EXIT.failed;
    }
    const tunnelFile = join(home, "cloudflared.yml");
    if (existsSync(tunnelFile)) steps.push({ what: tunnelFile, done: "kept" });
    writeFileSync(tunnelFile, set.config, { mode: 0o600 });
    writeTunnelConfig(configPath, "cloudflared.yml");
    touched(steps, tunnelFile);
    touched(steps, configPath);
    addresses = set.addresses;
  }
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
  // Every command finds the default home on its own; only another folder needs HEEL_HOME.
  const found = fromEnv || home === io.env["HEEL_HOME"] || home === defaultHeelHome();
  io.stdout.write(initSummary(found, addresses));
  return EXIT.ok;
}
