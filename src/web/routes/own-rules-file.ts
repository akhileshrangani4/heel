import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { ownerRulesFile } from "../../proposals/preview.ts";
import { findPerson } from "../../store/people.ts";
import { hasErrnoCode } from "../../util/errno.ts";
import type { HumanPlaneDeps } from "../deps.ts";

/** A path as rules files are named in the log of what heel hid: relative to home, with `/`. */
function displayName(home: string, path: string): string {
  return relative(home, path).split(sep).join("/");
}

/** Reads a rules file; empty when it doesn't exist yet. */
function readRules(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (!hasErrnoCode(error, "ENOENT")) throw error;
    return "";
  }
}

/** This person's own rules file: where it is, how the history names it, and its text. */
export function ownRulesFile(
  deps: Pick<HumanPlaneDeps, "ruleFiles" | "db" | "orgId">,
  userId: string,
): { path: string; display: string; text: string } | null {
  const files = deps.ruleFiles;
  if (files === undefined) return null;
  const name = findPerson(deps.db, deps.orgId, userId)?.name;
  if (name === undefined) return null;
  const path = ownerRulesFile(files.paths, name);
  if (path === null) return null;
  return { path, display: displayName(files.paths.home, path), text: readRules(path) };
}

/** The org rules file, read only. */
export function orgRulesFile(
  deps: Pick<HumanPlaneDeps, "ruleFiles">,
): { display: string; text: string } | null {
  const files = deps.ruleFiles;
  if (files === undefined) return null;
  return {
    display: displayName(files.paths.home, files.paths.orgFile),
    text: readRules(files.paths.orgFile),
  };
}
