import { realpathSync } from "node:fs";
import { GH_EGRESS } from "../definitions/cli/settings.ts";
import type { ConnectInput } from "./connect-input.ts";
import {
  checkCredentialEnv,
  deliverySettings,
  egressAllow,
  outsideSandbox,
} from "./delivery-settings.ts";
import type { CheckedSettings } from "./passthrough-settings.ts";

/** The binary a path names, or null when nothing is there. */
function realBinary(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** The settings a CLI account stores; see `definitions/cli/settings.ts`. */
export function cliAccountSettings(input: ConnectInput): CheckedSettings {
  const cli = input.cli;
  if (cli === undefined) {
    return { ok: false, code: "invalid_settings", message: "cli needs <command> and --bin <path>" };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(cli.command)) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "the command name is letters, digits, '.', '_' or '-'",
    };
  }
  if (!cli.bin.startsWith("/")) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "--bin must be an absolute path; heel never looks it up on PATH",
    };
  }
  // The path stored is the binary itself, not a link someone could repoint later (I-34).
  const real = realBinary(cli.bin);
  if (real === null) {
    return {
      ok: false,
      code: "invalid_settings",
      message: `--bin ${cli.bin} doesn't exist on this host`,
    };
  }
  if (real !== cli.bin) {
    return {
      ok: false,
      code: "invalid_settings",
      message: `--bin must be the binary itself, not a link: use ${real}`,
    };
  }
  if (cli.command === "kubectl") {
    // kubectl reads its credential from a kubeconfig file in the sandbox, and a
    // command can be pointed at that file (a symlink the agent leaves in its
    // work root, read with --from-file) and print or upload it. Until heel can
    // hand kubectl its credential without a readable file, it isn't offered.
    return {
      ok: false,
      code: "invalid_settings",
      message:
        "kubectl isn't supported by heel run yet: its credential would be readable by the command",
    };
  }
  if (input.credential?.type !== "static") {
    return {
      ok: false,
      code: "invalid_settings",
      message: "a cli account needs its credential (--credential-stdin)",
    };
  }
  if (cli.command === "gh") return ghSettings(cli);
  const npm = cli.command === "npm";
  if (npm && cli.noSandbox === true && (cli.credentialHosts ?? []).length > 0) {
    return {
      ok: false,
      code: "invalid_settings",
      message:
        "--no-sandbox isn't offered for npm with --credential-host: heel gives npm its token in a config file only the sandbox has",
    };
  }
  if (cli.credentialEnv === null && !(npm && (cli.credentialHosts ?? []).length > 0)) {
    if (npm) {
      return {
        ok: false,
        code: "invalid_settings",
        message:
          "npm needs --credential-host <registry host>: heel writes npm's token for it as a placeholder",
      };
    }
    return {
      ok: false,
      code: "invalid_settings",
      message: "a CLI heel doesn't know needs --credential-env <NAME>",
    };
  }
  if (cli.credentialEnv !== null) {
    const env = checkCredentialEnv(cli.credentialEnv, npm);
    if (!env.ok) return env;
  }
  const egress = [...cli.egress];
  if (egress.length > 0) {
    const allow = egressAllow(egress);
    if (!allow.ok) return allow;
  }
  const delivery = deliverySettings(
    {
      egress,
      credentialEnv: cli.credentialEnv,
      credentialHosts: cli.credentialHosts ?? [],
      credentialAuth: cli.credentialAuth ?? null,
      credentialDelivery: cli.credentialDelivery ?? null,
    },
    { npm },
  );
  if (!delivery.ok) return delivery;
  return {
    ok: true,
    settings: {
      transport: "cli",
      command: cli.command,
      bin: cli.bin,
      egress,
      credentialEnv: cli.credentialEnv,
      ...delivery.delivery,
      ...outsideSandbox(cli.noSandbox),
    },
  };
}

/** gh's token always goes through heel's egress proxy, to GitHub's hosts. */
function ghSettings(cli: NonNullable<ConnectInput["cli"]>): CheckedSettings {
  if (
    (cli.credentialHosts ?? []).length > 0 ||
    (cli.credentialAuth ?? null) !== null ||
    (cli.credentialDelivery ?? null) !== null
  ) {
    return {
      ok: false,
      code: "invalid_settings",
      message:
        "gh's token always goes through heel's egress proxy; leave out --credential-host, --credential-auth and --credential-delivery",
    };
  }
  const egress = [...GH_EGRESS, ...cli.egress];
  const allow = egressAllow(egress);
  if (!allow.ok) return allow;
  return {
    ok: true,
    settings: {
      transport: "cli",
      command: "gh",
      bin: cli.bin,
      egress,
      credentialEnv: null,
      ...outsideSandbox(cli.noSandbox),
    },
  };
}
