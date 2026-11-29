import type { Tool } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Definition } from "../../gateway/pipeline/ports.ts";
import type { AccountRecord } from "../../store/directory.ts";
import { type ApiDeps, accountToken } from "../api-deps.ts";
import { listedTools, type ToolRow, toolRow, toolTableDefinition } from "../tool-table.ts";
import { LinearClient } from "./client.ts";
import {
  type Box,
  fieldsOf,
  ISSUE_FIELDS,
  issueOf,
  mutated,
  shownIssue,
  subIssues,
  teamId,
  unmoved,
} from "./issues.ts";

/**
 * The Linear definition: heel's own tools on Linear's GraphQL API
 * (https://linear.app/developers/graphql), connected with
 * `heel connect linear --credential-stdin` (a personal API key or an OAuth
 * access token).
 *
 * - Actions: `linear.read`, `linear.issue.create`, `linear.issue.update`,
 *   `linear.issue.delete` and `linear.comment`.
 * - Rules see `team` (the team key, e.g. `ENG`) and `project` (the project
 *   id, when the issue has one), read from Linear before any rule. An issue
 *   named by its identifier (`ENG-123`) is resolved to its id, and the change
 *   is made to that id, the one rules saw.
 * - Moving an issue to another team or project isn't offered: a rule on the
 *   issue's team or project couldn't see where it goes.
 * - Deleting moves the issue to Linear's trash (`issueDelete`).
 * - heel offers no tool for webhooks, API keys or OAuth apps, which outlive
 *   revoking heel (I-70).
 */

type LinearTool = ToolRow<Box>;
const tool = toolRow<Box>();

const TeamKey = z
  .string()
  .regex(/^[A-Za-z0-9]{1,10}$/, "expected a team key like ENG")
  .transform((k) => k.toUpperCase());
const IssueRef = z
  .string()
  .regex(
    /^(?:[A-Za-z0-9]{1,10}-[0-9]{1,9}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/,
    "expected an issue identifier like ENG-123, or its id",
  );
const Uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const Title = z.string().min(1).max(255);
const Markdown = z.string().max(100_000);
const Priority = z.number().int().min(0).max(4);

function nextCursor(pageInfo: { endCursor?: unknown; hasNextPage?: unknown } | undefined): unknown {
  if (pageInfo?.hasNextPage !== true) return null;
  return pageInfo.endCursor ?? null;
}

const TOOLS: Record<string, LinearTool> = {
  list_issues: tool({
    returns:
      '{"issues": [{"id", "identifier", "title", "description", "state", "priority", "team", "project", "assignee", "url"}, ...], "next"} (next: the cursor for the next page, or None)',
    description: "List a team's issues, most recently updated first.",
    args: z.strictObject({
      team: TeamKey,
      first: z.number().int().min(1).max(100).default(25),
      after: z.string().max(500).optional(),
    }),
    readOnly: true,
    prepare: async (_box, args) => ({ args, action: "linear.read", fields: { team: args.team } }),
    run: (box, a, signal) =>
      box.client.request(
        `query Issues($team: String!, $first: Int!, $after: String) {
          issues(filter: { team: { key: { eq: $team } } }, first: $first, after: $after, orderBy: updatedAt) {
            nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } } }`,
        { team: a.team, first: a.first, after: a.after ?? null },
        signal,
      ),
    show: async (_box, data: Record<string, unknown>) => {
      const issues = data["issues"] as {
        nodes?: unknown[];
        pageInfo?: { endCursor?: unknown; hasNextPage?: unknown };
      };
      return {
        issues: (issues?.nodes ?? []).map(shownIssue),
        next: nextCursor(issues?.pageInfo),
      };
    },
  }),

  get_issue: tool({
    returns:
      '{"id", "identifier", "title", "description", "state", "priority", "team", "project", "assignee", "url"}',
    description: "Read one issue by its identifier (ENG-123) or id.",
    args: z.strictObject({ issue: IssueRef }),
    readOnly: true,
    prepare: async (box, args, _h, signal) => {
      const issue = await issueOf(box, args.issue, signal);
      return {
        args: { issue: issue.id },
        action: "linear.read",
        fields: fieldsOf(issue),
        targets: [issue.id],
      };
    },
    run: (box, a, signal) =>
      box.client.request(
        `query Issue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`,
        { id: a.issue },
        signal,
      ),
    show: async (_box, data: Record<string, unknown>) => shownIssue(data["issue"]),
  }),

  create_issue: tool({
    returns:
      '{"id", "identifier", "title", "description", "state", "priority", "team", "project", "assignee", "url"}',
    description: "Open an issue in a team.",
    args: z.strictObject({
      team: TeamKey,
      title: Title,
      description: Markdown.optional(),
      priority: Priority.optional(),
      project_id: Uuid.optional(),
    }),
    readOnly: false,
    prepare: async (box, args, _h, signal) => ({
      args: { ...args, team_id: await teamId(box, args.team, signal) },
      action: "linear.issue.create",
      fields: {
        team: args.team,
        ...(args.project_id !== undefined && { project: args.project_id }),
      },
    }),
    run: async (box, a, signal) =>
      mutated(
        await box.client.request(
          `mutation Create($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } } }`,
          {
            input: {
              teamId: a.team_id,
              title: a.title,
              ...(a.description !== undefined && { description: a.description }),
              ...(a.priority !== undefined && { priority: a.priority }),
              ...(a.project_id !== undefined && { projectId: a.project_id }),
            },
          },
          signal,
          true,
        ),
        "issueCreate",
      ),
    show: async (_box, payload: Record<string, unknown>) => shownIssue(payload["issue"]),
  }),

  update_issue: tool({
    returns:
      '{"id", "identifier", "title", "description", "state", "priority", "team", "project", "assignee", "url"}',
    description:
      "Change an issue's title, description, priority or state. Moving it to another team or project isn't offered.",
    args: z.strictObject({
      issue: IssueRef,
      title: Title.optional(),
      description: Markdown.optional(),
      priority: Priority.optional(),
      state_id: Uuid.optional(),
    }),
    readOnly: false,
    prepare: async (box, args, _h, signal) => {
      const issue = await issueOf(box, args.issue, signal);
      return {
        args: { ...args, issue: issue.id, checked: fieldsOf(issue) },
        action: "linear.issue.update",
        fields: fieldsOf(issue),
        targets: [issue.id],
      };
    },
    run: async (box, { issue, state_id, checked, ...change }, signal) => {
      await unmoved(box, issue, checked, signal);
      return mutated(
        await box.client.request(
          `mutation Update($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${ISSUE_FIELDS} } } }`,
          {
            id: issue,
            input: { ...change, ...(state_id !== undefined && { stateId: state_id }) },
          },
          signal,
          true,
        ),
        "issueUpdate",
      );
    },
    show: async (_box, payload: Record<string, unknown>) => shownIssue(payload["issue"]),
  }),

  delete_issue: tool({
    returns: '{"deleted"}',
    description:
      "Move an issue to Linear's trash, with its sub-issues. Refused when a sub-issue is in another team or project.",
    args: z.strictObject({ issue: IssueRef }),
    readOnly: false,
    prepare: async (box, args, _h, signal) => {
      const issue = await issueOf(box, args.issue, signal);
      const fields = fieldsOf(issue);
      // issueDelete also trashes the issue's sub-issues: each must sit where rules looked.
      const children = await subIssues(box, issue.id, signal);
      if (
        children.some(
          (c) => c.team !== fields.team || (c.project ?? null) !== (fields.project ?? null),
        )
      ) {
        return { deny: "unsupported" };
      }
      return {
        args: { issue: issue.id, checked: fields },
        action: "linear.issue.delete",
        fields,
        targets: [issue.id, ...children.map((c) => c.id)],
        items: 1 + children.length,
      };
    },
    run: async (box, a, signal) => {
      await unmoved(box, a.issue, a.checked, signal);
      return mutated(
        await box.client.request(
          `mutation Delete($id: String!) { issueDelete(id: $id) { success } }`,
          { id: a.issue },
          signal,
          true,
        ),
        "issueDelete",
      );
    },
    show: async () => ({ deleted: true }),
  }),

  add_comment: tool({
    returns: '{"id", "url"}',
    description: "Comment on an issue.",
    args: z.strictObject({ issue: IssueRef, body: Markdown.min(1) }),
    readOnly: false,
    prepare: async (box, args, _h, signal) => {
      const issue = await issueOf(box, args.issue, signal);
      return {
        args: { ...args, issue: issue.id, checked: fieldsOf(issue) },
        action: "linear.comment",
        fields: fieldsOf(issue),
        targets: [issue.id],
      };
    },
    run: async (box, a, signal) => {
      await unmoved(box, a.issue, a.checked, signal);
      return mutated(
        await box.client.request(
          `mutation Comment($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id url } } }`,
          { input: { issueId: a.issue, body: a.body } },
          signal,
          true,
        ),
        "commentCreate",
      );
    },
    show: async (_box, payload: Record<string, unknown>) => {
      const c = payload["comment"] as { id?: unknown; url?: unknown } | undefined;
      return { id: c?.id ?? null, url: c?.url ?? null };
    },
  }),
};

export const LINEAR_TOOLS: readonly Tool[] = listedTools(TOOLS);

export function linearDefinition(account: AccountRecord, deps: ApiDeps): Definition {
  const token = () => accountToken(deps, account);
  return toolTableDefinition({
    tools: TOOLS,
    listed: LINEAR_TOOLS,
    box: { client: new LinearClient(deps.fetch, token) },
    stateCheck: async () => "fail",
  });
}
