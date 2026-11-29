import { mkdirSync, writeFileSync } from "node:fs";
import { rulesPaths } from "../../src/config/rules.ts";
import { addAgent } from "../../src/gateway/agents.ts";
import { ownerRulesFile } from "../../src/proposals/preview.ts";
import { tempDir, testStore } from "../helpers/store.ts";

/** A rule object as an agent sends it; `then` is the rules file's own key. */
export const ruleOf = (fields: Record<string, unknown>, decision: string) =>
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  Object.fromEntries([...Object.entries(fields), ["then", decision]]);

export const NOW = new Date("2026-11-19T12:00:00Z");

export function setUp(ownerFile?: string) {
  const t = testStore();
  const { agentId } = addAgent(t.db, { orgId: t.orgId, ownerId: t.ownerId, name: "my-agent" }, NOW);
  const home = tempDir("heel-proposals-");
  const paths = rulesPaths(home);
  mkdirSync(paths.ownersDir, { recursive: true });
  const file = ownerRulesFile(paths, "owner");
  if (file === null) throw new Error("owner is a safe name");
  if (ownerFile !== undefined) writeFileSync(file, ownerFile);
  const who = { orgId: t.orgId, ownerId: t.ownerId, agentId };
  return { t, who, paths, file };
}

export const ASKS = `# My rules.
rules:
  # Anything else asks.
  - name: everything-else
    match: {}
    then: ask
`;

export const readRepos = {
  rule: ruleOf({ name: "read-repos", match: { action: "github.read" } }, "allow"),
  why: "so I can review your repos",
};
