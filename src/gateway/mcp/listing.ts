import type { Tool } from "@modelcontextprotocol/server";
import { accountsUsableBy } from "../../store/account-access.ts";
import type { AccountRecord } from "../../store/directory.ts";
import { errorShape } from "../../util/error-shape.ts";
import { isBuiltInProvider } from "../../vault/providers.ts";
import type { AuthenticatedAgent } from "../agent-tokens.ts";
import type { Definition } from "../pipeline/ports.ts";
import type { HeelTool } from "./heel-tools.ts";
import { directName, listedTool } from "./names.ts";
import type { McpScope, McpSurfaceDeps } from "./server.ts";
import { HEEL_STUBS_TOOL, RUN_CODE_TOOL } from "./tool-descriptions.ts";

/** What tools/list shows on each MCP scope: the accounts' tools, then heel's own. */

type ListingAccount = { account: AccountRecord; tools: NonNullable<Definition["tools"]> };

/** Of the accounts an agent may use, those whose definition lists tools. */
export function accountsWithTools(
  deps: McpSurfaceDeps,
  agent: AuthenticatedAgent,
): ListingAccount[] {
  return accountsUsableBy(deps.db, agent.orgId, agent.ownerId).flatMap((account) => {
    const tools = deps.definitions.forAccount(account)?.tools;
    if (tools === undefined) return [];
    return [{ account, tools }];
  });
}

/** tools/list for one surface; heel's own tools come last and can't be shadowed. */
export function toolLister(deps: McpSurfaceDeps, heel: ReadonlyMap<string, HeelTool>) {
  const heelListed = [...heel.values()].map(({ tool }) => tool);

  /** An account's tools as this scope lists them. */
  async function accountTools(
    { account, tools }: ListingAccount,
    rename: (tool: string) => string,
  ): Promise<Tool[]> {
    const listed = await tools(AbortSignal.timeout(10_000));
    const builtIn = isBuiltInProvider(account.provider);
    return listed
      .filter((tool) => !heel.has(tool.name))
      .map((tool) => listedTool(tool, rename(tool.name), builtIn));
  }

  async function listTools(agent: AuthenticatedAgent, scope: McpScope): Promise<Tool[]> {
    if (scope.kind === "code") return [RUN_CODE_TOOL, HEEL_STUBS_TOOL, ...heelListed];
    const accounts = accountsWithTools(deps, agent);
    if (scope.kind === "account") {
      const listing = accounts.find(({ account }) => account.alias === scope.alias);
      if (listing === undefined) return [...heelListed];
      return [...(await accountTools(listing, (name) => name)), ...heelListed];
    }
    const perAccount = await Promise.all(
      accounts.map(async (listing) => {
        const { alias } = listing.account;
        try {
          return await accountTools(listing, (name) => directName(alias, name));
        } catch (error) {
          // One unreachable upstream must not hide every other account's tools.
          deps.log.warn(
            { account: alias, error: errorShape(error) },
            "account's tools couldn't be listed; they are left out",
          );
          return [];
        }
      }),
    );
    return [...perAccount.flat(), ...heelListed];
  }

  return listTools;
}
