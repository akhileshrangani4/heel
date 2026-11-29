import type { ProviderFields } from "../../core/call.ts";
import { NotFoundError } from "../tool-table.ts";
import { type LinearClient, refused } from "./client.ts";

/**
 * A Linear issue as heel reads it: its team and project before any rule,
 * again just before a write, and as the agent sees it.
 */

export interface Box {
  client: LinearClient;
}

export const ISSUE_FIELDS = `id identifier title description url priority
  state { name } team { id key } project { id name } assignee { name }`;

interface LinearIssue {
  id: string;
  identifier: string;
  team: { id: string; key: string };
  project: { id: string } | null;
}

/**
 * The issue again, just before a write: if its team or project changed
 * since rules saw it (a person moved it while the call waited for approval),
 * nothing is sent.
 */
export async function unmoved(
  box: Box,
  id: string,
  fields: { team?: unknown; project?: unknown },
  signal: AbortSignal,
) {
  const now = fieldsOf(await issueOf(box, id, signal));
  if (now.team !== fields.team || (now.project ?? null) !== (fields.project ?? null)) {
    throw refused(["the issue moved to another team or project after heel checked it"]);
  }
}

/** Every sub-issue of an issue, at any depth, with its team and project. */
export async function subIssues(
  box: Box,
  id: string,
  signal: AbortSignal,
): Promise<{ id: string; team: string; project: string | undefined }[]> {
  const found: { id: string; team: string; project: string | undefined }[] = [];
  const queue = [id];
  while (queue.length > 0) {
    const parent = queue.shift() as string;
    let after: string | null = null;
    for (let page = 0; ; page++) {
      if (page > 20 || found.length > 1_000) throw new Error("too many sub-issues to read");
      const data = await box.client.request(
        `query Children($id: String!, $after: String) { issue(id: $id) {
          children(first: 100, after: $after) { nodes { id team { key } project { id } } pageInfo { hasNextPage endCursor } } } }`,
        { id: parent, after },
        signal,
      );
      const children = (data["issue"] as { children?: unknown } | null)?.children as
        | {
            nodes?: { id: string; team: { key: string }; project: { id: string } | null }[];
            pageInfo?: { hasNextPage?: boolean; endCursor?: string };
          }
        | undefined;
      if (children?.nodes === undefined) throw new Error("the sub-issues aren't readable");
      for (const child of children.nodes) {
        found.push({
          id: child.id,
          team: child.team.key.toUpperCase(),
          project: child.project?.id,
        });
        queue.push(child.id);
      }
      if (children.pageInfo?.hasNextPage !== true) break;
      after = children.pageInfo.endCursor ?? null;
    }
  }
  return found;
}

/** One issue, read before rules: its id, team and project. */
export async function issueOf(box: Box, ref: string, signal: AbortSignal): Promise<LinearIssue> {
  const data = await box.client.request(
    `query Issue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`,
    { id: ref },
    signal,
  );
  const issue = data["issue"] as LinearIssue | null;
  if (issue === null || typeof issue?.id !== "string" || typeof issue.team?.key !== "string") {
    throw new NotFoundError(`issue ${ref}`);
  }
  return issue;
}

export function fieldsOf(issue: LinearIssue): ProviderFields {
  return {
    team: issue.team.key.toUpperCase(),
    ...(issue.project === null ? {} : { project: issue.project.id }),
  };
}

export async function teamId(box: Box, key: string, signal: AbortSignal): Promise<string> {
  const data = await box.client.request(
    `query Team($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id key } } }`,
    { key },
    signal,
  );
  const nodes = (data["teams"] as { nodes?: { id: string; key: string }[] } | null)?.nodes ?? [];
  const match = nodes.filter((t) => t.key.toUpperCase() === key);
  if (match.length !== 1 || match[0] === undefined) throw new NotFoundError(`team ${key}`);
  return match[0].id;
}

export const shownIssue = (raw: unknown) => {
  const i = raw as Record<string, unknown> | null;
  if (i === null) return null;
  return {
    id: i["id"],
    identifier: i["identifier"],
    title: i["title"],
    description: i["description"] ?? null,
    state: (i["state"] as { name?: unknown } | null)?.name ?? null,
    priority: i["priority"] ?? null,
    team: (i["team"] as { key?: unknown } | null)?.key ?? null,
    project: (i["project"] as { name?: unknown } | null)?.name ?? null,
    assignee: (i["assignee"] as { name?: unknown } | null)?.name ?? null,
    url: i["url"] ?? null,
  };
};

/** The result of a mutation: its `success`, or an error when Linear said no. */
export function mutated(data: Record<string, unknown>, name: string) {
  const payload = data[name] as { success?: unknown } & Record<string, unknown>;
  if (payload?.success !== true) throw refused([`${name} didn't succeed`]);
  return payload;
}
