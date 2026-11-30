import type { CompiledRule, CompiledRulesFile } from "./compile.ts";
import type { RuleSet } from "./evaluate.ts";
import { evalCondition } from "./match.ts";

/**
 * Which rules a rename moves an agent in or out of. Pure. Rules match an
 * agent by name, so renaming it can stop an `ask` or `deny` rule matching
 * and let a later `allow` decide. Only the `agent` condition is read: a rule
 * counts whatever account or action it names.
 */

export interface RenameEffect {
  /** Rules whose agent condition matches the old name but not the new one. */
  stop: number;
  /** Rules whose agent condition matches the new name but not the old one. */
  start: number;
}

/** Whether a rule's agent condition (exact names or a `matches` pattern) matches this name. */
function namesAgent(rule: CompiledRule, name: string): boolean {
  const condition = rule.conditions.find((c) => c.key === "agent");
  if (condition === undefined) return false;
  return evalCondition(condition, { kind: "single", value: name }) === true;
}

/** The rules that apply to an owner's agents: the org file's, then the owner's. */
function rulesFor(set: RuleSet, owner: string): readonly CompiledRule[] {
  const files: CompiledRulesFile[] = [];
  if (set.org !== null) files.push(set.org);
  const own = set.owners.get(owner);
  if (own !== undefined) files.push(own);
  return files.flatMap((file) => file.rules);
}

/** How renaming `from` to `to` changes which of its owner's rules name the agent. */
export function renameEffect(
  set: RuleSet | null,
  owner: string,
  from: string,
  to: string,
): RenameEffect {
  const effect = { stop: 0, start: 0 };
  if (set === null) return effect;
  for (const rule of rulesFor(set, owner)) {
    const before = namesAgent(rule, from);
    const after = namesAgent(rule, to);
    if (before && !after) effect.stop += 1;
    if (after && !before) effect.start += 1;
  }
  return effect;
}

/** How many of its owner's rules name the agent now: what a rename would move it out of. */
export function rulesNamingAgent(set: RuleSet | null, owner: string, name: string): number {
  if (set === null) return 0;
  return rulesFor(set, owner).filter((rule) => namesAgent(rule, name)).length;
}
