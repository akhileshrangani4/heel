import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Document, isMap, isNode, isSeq, parse, parseDocument, YAMLSeq } from "yaml";
import { compileRulesText, type RulesPaths } from "../config/rules.ts";
import { formatYamlIssue } from "../config/yaml.ts";
import { canonicalHash } from "../core/canonical.ts";
import type { CompiledRulesFile } from "../core/rules/compile.ts";
import { checkedWorkRoots } from "../gateway/agents.ts";
import { AgentError, findAgentByName } from "../store/agents.ts";
import type { HeelDb } from "../store/db.ts";
import type { ProposalRow } from "../store/proposals.ts";
import { hasErrnoCode } from "../util/errno.ts";
import type { Failure } from "../util/result.ts";

/** The owner's rules file: where it is, and what applying a proposal would make it. */

/** A user name heel will put in a file name: no path separators, no leading dot. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,127}$/;

/**
 * The owner's rules file, `rules/<name>.yaml`: the same name the pipeline
 * looks rules up by. Null for a name that isn't safe in a path.
 */
export function ownerRulesFile(paths: RulesPaths, userName: string): string | null {
  if (!SAFE_NAME.test(userName) || userName.includes("..")) return null;
  return join(paths.ownersDir, `${userName}.yaml`);
}

/** The owner's file as it is now: its text, or null when there is none. */
function readOwnerFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (hasErrnoCode(error, "ENOENT")) return null;
    throw error;
  }
}

/** What applying a proposal would do, worked out from the file on disk now. */
export type ProposalPreview =
  | {
      ok: true;
      before: string;
      after: string;
      /** Hash of `after` and the agent's workdirs after: the passkey challenge binds to it. */
      sha: string;
      /** The rules already in the file, which the proposed ones go before. */
      existing: number;
      /** Each proposed rule's place in the file after, from 1, in proposal order: the first match decides. */
      positions: number[];
      /** The agent's `heel run` directories after the change, as stored; null when none are proposed. */
      workRoots: string[] | null;
      /**
       * Each proposed directory as heel would store it, symlinks followed, in
       * proposal order. The owner approves these, not the agent's spelling.
       */
      added: string[];
    }
  | Failure<"workdirs_refused" | "file_unusable" | "anchor_gone" | "not_mergeable">;

/** What a preview needs to check proposed workdirs: the agent's own and heel's home. */
export interface WorkdirContext {
  db: HeelDb;
  orgId: string;
  /** heel's own files, which no workdir may overlap. */
  protectedPaths: readonly string[];
}

/** Pure: the hash a passkey signs for a proposal, over everything applying it changes. */
function proposalSha(after: string, workRoots: readonly string[] | null): string {
  const hash = createHash("sha256").update(after);
  if (workRoots !== null) hash.update(`\0workdirs\0${JSON.stringify(workRoots)}`);
  return hash.digest("hex");
}

/**
 * Inserts the proposed rules at the top of the owner's file, each with a
 * comment naming the agent and its why, and checks the result compiles.
 * Comments and layout already in the file stay as they are.
 */
function joinComments(above: string, own: string | null | undefined): string {
  if (own) return `${above}\n${own}`;
  return above;
}

function ruleNode(list: YAMLSeq, current: CompiledRulesFile | null, hash: string): unknown {
  const target = current?.rules.find((rule) => rule.hash === hash);
  if (target === undefined) return undefined;
  return list.items[target.index - 1];
}

/** heel's own suggestions say so: the agent didn't ask for them. */
function proposedBy(origin: ProposalRow["origin"] | undefined, agentName: string): string {
  if (origin === "heel") return `Suggested by heel for ${agentName}`;
  return `Proposed by ${agentName}`;
}

function proposedComment(by: string, why: string | null): string {
  if (why === null) return ` ${by}`;
  return ` ${by}: ${why}`;
}

function anchorFor(anchors: Map<string, unknown>, before: string | undefined): unknown {
  if (before === undefined) return undefined;
  return anchors.get(before);
}

export function previewProposal(
  proposal: Pick<ProposalRow, "rules" | "hide" | "workdirs"> & Partial<Pick<ProposalRow, "origin">>,
  file: string,
  display: string,
  agentName: string,
  workdirs?: WorkdirContext,
): ProposalPreview {
  let workRoots: string[] | null = null;
  let added: string[] = [];
  if (proposal.workdirs.length > 0) {
    if (workdirs === undefined) {
      const message = "heel can't change this agent's workdirs from here.";
      return { ok: false, code: "workdirs_refused", message };
    }
    try {
      const current = currentWorkRoots(workdirs.db, workdirs.orgId, agentName);
      const checked = checkedWorkRoots(
        workdirs.db,
        workdirs.orgId,
        agentName,
        [...current, ...proposal.workdirs.map((w) => w.path)],
        workdirs.protectedPaths,
      ).workRoots;
      added = checked.slice(current.length);
      workRoots = [...new Set(checked)];
    } catch (error) {
      if (!(error instanceof AgentError)) throw error;
      const message = `heel can't add these workdirs: ${error.message}.`;
      return { ok: false, code: "workdirs_refused", message };
    }
  }
  // Workdirs alone leave the rules file exactly as it is.
  if (proposal.rules.length === 0 && proposal.hide.length === 0) {
    const text = readOwnerFile(file) ?? "";
    return {
      ok: true,
      before: text,
      after: text,
      sha: proposalSha(text, workRoots),
      existing: 0,
      positions: [],
      workRoots,
      added,
    };
  }
  const before = readOwnerFile(file);
  let current: CompiledRulesFile | null = null;
  if (before !== null) {
    const compiled = compileRulesText(before, file, display, "owner");
    if (!compiled.ok) {
      return {
        ok: false,
        code: "file_unusable",
        message: `${display} has an error, so heel can't add to it until it's fixed: ${compiled.issues
          .map(formatYamlIssue)
          .join("; ")}`,
      };
    }
    current = compiled.file;
  }
  const source = before ?? "rules: []\n";
  let doc = parseDocument(source);
  // A file with only comments compiles as an empty mapping; keep the comments.
  if (doc.contents === null) doc = parseDocument(`${source.replace(/\n?$/, "\n")}rules: []\n`);
  if (!isMap(doc.contents)) {
    return { ok: false, code: "file_unusable", message: `${display} isn't a mapping` };
  }
  let seq = doc.get("rules", true);
  if (!isSeq(seq)) {
    seq = new YAMLSeq();
    doc.set("rules", seq);
  }
  const list = seq as YAMLSeq;
  const existing = list.items.length;
  // A comment above the first rule is stored on the list itself; keep it with
  // that rule, rather than above the new ones.
  const first = list.items[0];
  if (isNode(first) && list.commentBefore) {
    first.commentBefore = joinComments(list.commentBefore, first.commentBefore);
    list.commentBefore = null;
  }
  // Where each `before` rule sits, found before anything moves.
  const anchors = new Map<string, unknown>();
  for (const r of proposal.rules) {
    if (r.before === undefined) continue;
    const node = ruleNode(list, current, r.before);
    if (node === undefined) {
      return {
        ok: false,
        code: "anchor_gone",
        message:
          "The rule this suggestion goes before has changed or gone since heel suggested it. Reject it; heel suggests it again if it still fits.",
      };
    }
    anchors.set(r.before, node);
  }
  proposal.rules
    .slice()
    .reverse()
    .forEach((r) => {
      const node = doc.createNode(r.rule);
      node.commentBefore = proposedComment(proposedBy(proposal.origin, agentName), r.why);
      const anchor = anchorFor(anchors, r.before);
      if (anchor === undefined) list.items.unshift(node);
      else list.items.splice(list.items.indexOf(anchor as never), 0, node);
    });
  if (proposal.hide.length > 0) {
    let hideSeq = doc.get("hide", true);
    if (!isSeq(hideSeq)) {
      hideSeq = new YAMLSeq();
      doc.set("hide", hideSeq);
    }
    for (const h of proposal.hide) {
      const node = doc.createNode(h.entry);
      node.commentBefore = proposedComment(`Proposed by ${agentName}`, h.why);
      (hideSeq as YAMLSeq).items.push(node);
    }
  }
  const after = doc.toString();
  const compiledAfter = compileRulesText(after, file, display, "owner");
  if (!compiledAfter.ok) {
    return {
      ok: false,
      code: "not_mergeable",
      message: `these rules can't be added to ${display}: ${compiledAfter.issues.map((i) => i.message).join("; ")}`,
    };
  }
  const merged = compiledAfter.file;
  // heel rewrites the whole file, so check every rule already there still
  // says exactly what it said, in the same order, and that the hide list is
  // the one that was there with exactly the proposed entries after it.
  // Where the new rules land: first, or right before their `before` rule.
  const had = current?.rules.map((rule) => rule.hash) ?? [];
  // A number stands for the proposed rule at that index in the proposal.
  const layout: (string | number)[] = [...had];
  for (let i = proposal.rules.length - 1; i >= 0; i--) {
    const before = proposal.rules[i]?.before;
    if (before === undefined) layout.unshift(i);
    else layout.splice(layout.indexOf(before), 0, i);
  }
  const placedRight =
    merged.rules.length === layout.length &&
    layout.every((hash, i) => typeof hash === "number" || merged.rules[i]?.hash === hash);
  const positions = proposal.rules.map((_, i) => layout.indexOf(i) + 1);
  const hideOf = (text: string | null): string[] => {
    if (text === null) return [];
    const parsed = parse(text) as { hide?: unknown } | null;
    if (!Array.isArray(parsed?.hide)) return [];
    return parsed.hide.map((entry) => canonicalHash(entry));
  };
  const hideBefore = hideOf(before);
  const hideAfter = hideOf(after);
  const wantHide = [...hideBefore, ...proposal.hide.map((h) => canonicalHash(h.entry))];
  const sameHide =
    hideAfter.length === wantHide.length && hideAfter.every((hash, i) => hash === wantHide[i]);
  if (!placedRight || !sameHide) {
    return {
      ok: false,
      code: "not_mergeable",
      message: `heel couldn't add these without changing what ${display} already says. Add them by hand.`,
    };
  }
  return {
    ok: true,
    before: before ?? "",
    after,
    sha: proposalSha(after, workRoots),
    existing,
    positions,
    workRoots,
    added,
  };
}

/** The directories an agent's `heel run` may use now. */
function currentWorkRoots(db: HeelDb, orgId: string, agentName: string): string[] {
  return findAgentByName(db, orgId, agentName)?.workRoots ?? [];
}

/** A proposed rule or hide entry as YAML, for the approval page. */
export function ruleYaml(rule: Record<string, unknown>): string {
  return new Document(rule).toString();
}
