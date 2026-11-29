import { z } from "zod";
import { type ToolRow, toolRow } from "../tool-table.ts";
import type { GitHubApi } from "./api.ts";
import type { GitHubClient } from "./client.ts";

/** What the GitHub tools share: their box, argument types, and how an issue is shown. */

export interface Box {
  client: GitHubClient;
  api: GitHubApi;
}

export type GitHubTool = ToolRow<Box>;
export const tool = toolRow<Box>();

export const Repo = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/, "expected owner/name")
  .refine((r) => !r.split("/").some((part) => part === "." || part === ".."), "expected owner/name")
  .transform((r) => r.toLowerCase());
export const Number_ = z.number().int().min(1).max(2_147_483_647);
export const State = z.enum(["open", "closed", "all"]).default("open");
export const Page = z.number().int().min(1).max(1_000).default(1);
export const PerPage = z.number().int().min(1).max(100).default(30);
export const Text = z.string().max(65_536);
export const Title = z.string().min(1).max(256);
/** A branch, tag or commit, by git's ref rules: no `..`, `@{`, leading `-` or `.`, `.lock` ending. */
export const Ref = z
  .string()
  .regex(/^[^\s~^:?*[\\]{1,255}$/, "expected a branch, tag or commit")
  .refine(
    (r) =>
      !r.includes("..") &&
      !r.includes("@{") &&
      !r.startsWith("-") &&
      !r.endsWith(".lock") &&
      !r.endsWith("/") &&
      !r.split("/").some((part) => part === "" || part.startsWith(".")),
    "expected a branch, tag or commit",
  );
/** A path in the repo: no leading slash, no `.` or `..` segments. */
export const FilePath = z
  .string()
  .min(1)
  .max(4_096)
  .refine(
    (p) => !p.startsWith("/") && !p.split("/").some((s) => s === "" || s === "." || s === ".."),
    "expected a path inside the repo",
  );

export const read = (repo: string, targets?: string[]) => ({
  action: "github.read",
  repo,
  ...(targets !== undefined && { targets }),
});
export const pr = (repo: string, number: number) => `${repo}#${number}`;
export const encode = (path: string) => path.split("/").map(encodeURIComponent).join("/");

function labelNames(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return [];
  return (raw as { name?: unknown }[]).map((l) => l.name);
}

function countOf(raw: unknown): number | null {
  if (typeof raw === "number") return raw;
  return null;
}

/** An issue or pull request as the agent reads it. */
export function shownIssue(raw: unknown) {
  const i = raw as Record<string, unknown>;
  return {
    number: i["number"],
    title: i["title"],
    state: i["state"],
    body: i["body"] ?? null,
    author: (i["user"] as { login?: unknown } | null)?.login ?? null,
    labels: labelNames(i["labels"]),
    url: i["html_url"] ?? null,
    created_at: i["created_at"] ?? null,
    updated_at: i["updated_at"] ?? null,
    closed_at: i["closed_at"] ?? null,
    comments: countOf(i["comments"]),
    ...(i["head"] !== undefined && {
      head: (i["head"] as { ref?: unknown; sha?: unknown }).ref ?? null,
      head_sha: (i["head"] as { sha?: unknown }).sha ?? null,
      base: (i["base"] as { ref?: unknown } | undefined)?.ref ?? null,
      draft: i["draft"] ?? false,
      merged: i["merged"] ?? null,
    }),
  };
}
/** What `shownIssue` returns, for the tools' `returns`. */
export const ISSUE =
  '{"number", "title", "state", "body", "author", "labels", "url", "created_at", "updated_at", "closed_at", "comments"}';
export const PULL =
  '{"number", "title", "state", "body", "author", "labels", "url", "created_at", "updated_at", "closed_at", "comments", "head", "head_sha", "base", "draft", "merged"}';
export function shownList(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw.map(shownIssue);
}
export const passThrough = async (_box: Box, result: unknown) => result;
