import type { Viewer } from "../layout.ts";
import { type RenamePageProps, renamePage } from "../rename-request.ts";
import type { RequestCard } from "../request-cards.ts";
import { NOW } from "./fixtures.ts";
import { pageStory, type Story } from "./story.ts";

// ── Rename requests: an agent asks its owner for a new name ─────────────────

const OWNER: Viewer = { name: "michael", role: "admin", csrfToken: "preview" };

const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

const RENAME: RenamePageProps = {
  id: "req_01JD8Q7RENAME000000000001",
  from: "claude-code-heel",
  to: "mbp16-claude-code",
  status: "pending",
  why: "So each approval says which machine is asking.",
  createdAt: minutes(-2),
  expiresAt: days(7),
  decision: null,
  now: NOW,
  rules: {
    stop: ['rule 2 "ask before mail" (rules/michael.yaml:8)'],
    start: ['rule 5 "laptops read freely" (rules/michael.yaml:21)'],
  },
  problem: null,
  hash: "preview-hash",
  reject: { action: "/requests/req_01JD8Q7RENAME000000000001/reject", csrfToken: "preview" },
  approved: false,
};

const LONG = "a-very-long-agent-name-from-a-workstation-hostname-and-its-client";

/** The rename card in the Approvals list. */
export const RENAME_CARD: RequestCard = {
  kind: "rename",
  id: RENAME.id,
  agent: RENAME.from,
  to: RENAME.to,
  why: RENAME.why,
  createdAt: RENAME.createdAt,
  expiresAt: RENAME.expiresAt,
};

const rename = (state: string, label: string, props: RenamePageProps): Story =>
  pageStory(
    "rename-request",
    state,
    label,
    "Rename request",
    "approvals",
    () => renamePage(props),
    OWNER,
  );

const DECIDED = { by: "michael", at: minutes(-1) };

export const RENAME_STORIES: readonly Story[] = [
  rename("pending", "One rule stops naming it, one starts", RENAME),
  rename("no-rules", "No rule names either name", {
    ...RENAME,
    rules: { stop: [], start: [] },
    why: null,
  }),
  rename("long", "64-character names, three rules each way", {
    ...RENAME,
    from: LONG.slice(0, 64),
    to: `${LONG.slice(0, 60)}-two`,
    rules: {
      stop: [...RENAME.rules.stop, ...RENAME.rules.stop, ...RENAME.rules.stop],
      start: RENAME.rules.start,
    },
  }),
  rename("taken", "The name was taken since: only Reject", {
    ...RENAME,
    problem: "The name mbp16-claude-code is taken: another agent has it or had it.",
  }),
  rename("approved", "After approving", {
    ...RENAME,
    status: "approved",
    decision: DECIDED,
    approved: true,
  }),
  rename("rejected", "Rejected", { ...RENAME, status: "rejected", decision: DECIDED }),
];
