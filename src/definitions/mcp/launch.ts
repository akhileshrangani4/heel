import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "../../log.ts";
import { programStarter, type StarterDeps } from "../program-starter.ts";
import { stdioSandboxSpec } from "./settings.ts";
import type { StdioLauncher } from "./upstream.ts";

/**
 * How heel starts a local (stdio) MCP server: in the
 * sandbox (or outside it, when its owner connected it with `--no-sandbox`,
 * ADR 0011), in a work directory of its own under heel's home and
 * nothing else of heel's, with the credential handled as `stdioSandboxSpec`
 * says. Refused egress, and requests heel's proxy refused to add the
 * credential to, are logged against the account.
 */
export function sandboxLauncher(
  deps: StarterDeps & {
    home: string;
    log: Logger;
  },
): StdioLauncher {
  return async (account, settings, credential) => {
    const start = programStarter(settings.noSandbox === true, deps);
    if (start === null) {
      throw new Error("local MCP servers need the sandbox, which isn't available on this host");
    }
    const workRoot = join(deps.home, "mcp", account.alias);
    mkdirSync(workRoot, { recursive: true, mode: 0o700 });
    const spec = await stdioSandboxSpec(settings, { workRoot, credential, alias: account.alias });
    return start(spec, {
      onEgress: (decision) => {
        if (decision.allowed) return;
        deps.log.warn(
          { account: account.alias, target: decision.target, reason: decision.reason },
          "local MCP server: egress refused",
        );
      },
      onCredentialRequest: (event) => {
        if (event.refused === undefined) return;
        deps.log.warn(
          {
            account: account.alias,
            target: event.target,
            method: event.method,
            reason: event.refused,
          },
          "local MCP server: heel refused a request to a credential host",
        );
      },
    });
  };
}
