import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import { type RulesPaths, rulesPaths } from "../../src/config/rules.ts";
import { facts, oneRule } from "./helpers.ts";

export let home: string;
export let paths: RulesPaths;

/** Gives each test in the calling file a fresh $HEEL_HOME, and removes it afterwards. */
export function useRulesHome(): void {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "heel-rules-"));
    paths = rulesPaths(home);
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });
}

export function writeOrg(yaml: string): void {
  writeFileSync(paths.orgFile, yaml);
}

export function writeOwner(user: string, yaml: string, name = `${user}.yaml`): void {
  mkdirSync(paths.ownersDir, { recursive: true });
  writeFileSync(join(paths.ownersDir, name), yaml);
}

export const allowSends = oneRule("{ action: email.send }");
export const send = facts({ action: "email.send", recipients: ["a@company.com"] });
