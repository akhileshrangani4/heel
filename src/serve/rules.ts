import type { HeelConfig } from "../config/resolve.ts";
import { rulesPaths } from "../config/rules.ts";
import { type ReloadOutcome, RulesHolder, watchRules } from "../config/rules-reload.ts";
import { formatYamlIssue } from "../config/yaml.ts";
import type { Logger } from "../log.ts";
import type { Closer } from "./closers.ts";

/** Logs a rules load: what loaded and its warnings, or why the edit was refused. */
export function logRulesOutcome(log: Logger, outcome: ReloadOutcome): void {
  if (outcome.ok) {
    const { files, warnings } = outcome.loaded;
    log.info({ files: files.map((file) => file.file) }, "rules loaded");
    if (files.length === 0) {
      log.warn(
        { code: "no_rules" },
        "no rules files, so every call is denied. Write rules in $HEEL_HOME/rules/<user>.yaml (docs/rules.md); heel loads them without a restart",
      );
    }
    for (const warning of warnings)
      log.warn({ warning: formatYamlIssue(warning) }, "rules warning");
    return;
  }
  const issues = outcome.error.issues.map(formatYamlIssue);
  if (outcome.heldOwners.length > 0) {
    log.error(
      { issues, heldOwners: outcome.heldOwners },
      "rules invalid; those owners' last valid rules keep deciding, and every other edit applied",
    );
  } else if (outcome.keptLastGood) {
    log.error({ issues }, "rules invalid; the last valid set keeps deciding");
  } else {
    log.error({ issues }, "rules invalid; every call is denied until they are fixed");
  }
}

/**
 * Loads the rules and watches them for edits. Invalid rules at boot don't
 * stop heel: every call is denied, and the human plane stays up so people
 * can fix the file and pause agents.
 */
export function startRules(
  options: { config: HeelConfig; log: Logger; rulesDebounceMs?: number },
  closers: Closer[],
  /** After every load: records rules-file changes made outside heel. */
  notice: () => void,
): RulesHolder {
  const { config, log } = options;
  const rules = new RulesHolder(rulesPaths(config.home));
  logRulesOutcome(log, rules.reload());
  notice();
  try {
    const watcher = watchRules(rules, {
      onReload: (outcome) => {
        logRulesOutcome(log, outcome);
        notice();
      },
      onError: (err) =>
        log.error({ err }, "rules watcher failed; edits may not load until heel restarts"),
      ...(options.rulesDebounceMs === undefined ? {} : { debounceMs: options.rulesDebounceMs }),
    });
    closers.push(() => watcher.close());
  } catch (err) {
    log.error({ err, home: config.home }, "rules hot reload unavailable; restart heel after edits");
  }
  return rules;
}
