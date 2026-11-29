import type { PauseNotice } from "../layout.ts";
import { pauseControl } from "../pause-control.ts";
import { pendingList } from "../pending-list.ts";
import { oidcSignIn, passkeySignIn } from "../sign-in.ts";
import { standingApprovalList } from "../standing-approval-list.ts";
import { CALL_STORIES } from "./call-stories.ts";
import {
  ACTIVE_PAUSES,
  ACTIVE_STANDING,
  AGENT_PAUSE,
  APPROVED_ROWS,
  DENIED_ROWS,
  EXPIRED_ROWS,
  EXPIRED_STANDING,
  NOW,
  PAUSE_ACCOUNTS,
  PAUSE_AGENTS,
  PAUSED_ROWS,
  PAUSED_STANDING,
  PENDING_ROWS,
  REVOKED_STANDING,
} from "./fixtures.ts";

import {
  ADMIN,
  ALICE,
  form,
  LOAD_ERROR,
  LONG_AGENT_NAME,
  LONG_ALIAS,
  PREVIEW_CEREMONY,
  type RequiredState,
  type Story,
} from "./story.ts";

const PAUSE_FORM = form("/pause");
const REVOKE_FORM = form("/standing/revoke");

function pendingCount(load: Parameters<typeof pendingList>[0]["load"]): number {
  if (!load.ok) return 0;
  return load.rows.filter((r) => r.status === "pending").length;
}

const pending = (
  state: RequiredState,
  label: string,
  load: Parameters<typeof pendingList>[0]["load"],
  pause: PauseNotice | null = null,
): Story => ({
  component: "pending-list",
  state,
  label,
  title: "Approvals",
  viewer: ALICE,
  current: "approvals",
  pause,
  waiting: pendingCount(load),
  body: () => pendingList({ now: NOW, load }),
});

const pauseStory = (
  state: RequiredState,
  label: string,
  props: Omit<Parameters<typeof pauseControl>[0], "pauseForm" | "onResume">,
): Story => ({
  component: "pause-control",
  state,
  label,
  title: "Pause",
  viewer: ADMIN,
  current: "pause",
  pause: null,
  body: () => pauseControl({ ...props, pauseForm: PAUSE_FORM, onResume: PREVIEW_CEREMONY.resume }),
});

const pauseLoad = (active: typeof ACTIVE_PAUSES) =>
  ({
    ok: true,
    active,
    agents: PAUSE_AGENTS,
    accounts: PAUSE_ACCOUNTS,
    canPauseAll: true,
  }) as const;

const standingStory = (
  state: RequiredState,
  label: string,
  load: Parameters<typeof standingApprovalList>[0]["load"],
  pause: PauseNotice | null = null,
): Story => ({
  component: "standing-approvals",
  state,
  label,
  title: "Standing approvals",
  viewer: ALICE,
  current: "standing",
  pause,
  body: () => standingApprovalList({ now: NOW, load, revokeForm: REVOKE_FORM }),
});

/** Set on purpose for the `paused` story: a sign-in page must not show it. */
function pauseIn(state: string): PauseNotice | null {
  if (state === "paused") return AGENT_PAUSE;
  return null;
}

const oidc = (
  state: RequiredState,
  label: string,
  notice: Parameters<typeof oidcSignIn>[0]["notice"],
): Story => ({
  component: "sign-in-oidc",
  state,
  label,
  title: "Sign in",
  viewer: null,
  pause: pauseIn(state),
  body: () => oidcSignIn({ providerName: "Acme SSO", startHref: "/auth/oidc/start", notice }),
});

const passkey = (
  state: string,
  label: string,
  notice: Parameters<typeof passkeySignIn>[0]["notice"],
  enrolled = true,
): Story => ({
  component: "sign-in-passkey",
  state,
  label,
  title: "Sign in",
  viewer: null,
  pause: pauseIn(state),
  body: () =>
    passkeySignIn({
      onSignIn: PREVIEW_CEREMONY.signIn,
      challengeId: "chl_preview01",
      enrolled,
      notice,
    }),
});

export const STORIES: readonly Story[] = [
  ...CALL_STORIES,

  pending("pending", "Requests waiting", { ok: true, rows: PENDING_ROWS }),
  pending("approved", "Approved and executed requests", { ok: true, rows: APPROVED_ROWS }),
  pending("denied", "A denied request", { ok: true, rows: DENIED_ROWS }),
  pending("expired", "An expired request", { ok: true, rows: EXPIRED_ROWS }),
  pending("paused", "Requests under a pause", { ok: true, rows: PAUSED_ROWS }, AGENT_PAUSE),
  pending("error", "The list couldn't be loaded", {
    ok: false,
    code: "load_failed",
    message: LOAD_ERROR,
  }),
  { ...pending("pending", "", { ok: true, rows: [] }), state: "empty", label: "Nothing waiting" },

  pauseStory("pending", "Nothing paused: pause is one tap", {
    outcome: { kind: "none" },
    load: pauseLoad([]),
  }),
  pauseStory("approved", "Resume approved with a passkey", {
    outcome: { kind: "resumed", scope: "account", target: "gmail-work" },
    load: pauseLoad(ACTIVE_PAUSES),
  }),
  pauseStory("denied", "Resume refused: passkey check failed", {
    outcome: {
      kind: "resume-refused",
      scope: "agent",
      target: "inbox-bot",
      reason: "the passkey wasn't recognised.",
    },
    load: pauseLoad(ACTIVE_PAUSES),
  }),
  pauseStory("expired", "Resume challenge expired", {
    outcome: { kind: "challenge-expired", scope: "agent", target: "inbox-bot" },
    load: pauseLoad(ACTIVE_PAUSES),
  }),
  pauseStory("paused", "Paused: resume needs a passkey", {
    outcome: { kind: "paused", scope: "agent", target: "inbox-bot" },
    load: pauseLoad(ACTIVE_PAUSES),
  }),
  pauseStory("error", "Pause state couldn't be loaded", {
    outcome: { kind: "none" },
    load: { ok: false, code: "load_failed", message: LOAD_ERROR },
  }),

  standingStory("pending", "None granted yet", { ok: true, rows: [] }),
  standingStory("approved", "Active standing approvals", { ok: true, rows: ACTIVE_STANDING }),
  standingStory("denied", "Revoked", { ok: true, rows: REVOKED_STANDING }),
  standingStory("expired", "Expired and lapsed", { ok: true, rows: EXPIRED_STANDING }),
  standingStory(
    "paused",
    "Active, under a pause",
    { ok: true, rows: PAUSED_STANDING },
    AGENT_PAUSE,
  ),
  standingStory("error", "Couldn't be loaded", {
    ok: false,
    code: "load_failed",
    message: LOAD_ERROR,
  }),

  // Sign-in (OIDC)
  oidc("pending", "Waiting to sign in", { kind: "none" }),
  oidc("approved", "Signed out after a session", { kind: "signed-out" }),
  oidc("denied", "IdP refused the sign-in", {
    kind: "error",
    message: "Your account isn't in a group heel accepts. Ask an admin.",
  }),
  oidc("expired", "Session expired (12 h cap)", { kind: "session-expired" }),
  oidc("paused", "Signed out while an agent is paused: no pause shown", { kind: "none" }),
  oidc("error", "IdP unreachable", {
    kind: "error",
    message: "Acme SSO didn't respond. Try again in a minute.",
  }),

  // Sign-in (passkey)
  passkey("pending", "Waiting to sign in", { kind: "none" }),
  passkey("approved", "Signed out after a session", { kind: "signed-out" }),
  passkey("denied", "Passkey not recognised", {
    kind: "error",
    message: "That passkey isn't enrolled on this install.",
  }),
  passkey("expired", "Session expired", { kind: "session-expired" }),
  passkey("paused", "Signed out while an agent is paused: no pause shown", { kind: "none" }),
  passkey("error", "Ceremony failed", {
    kind: "error",
    message: "The browser cancelled the passkey check.",
  }),
  passkey("not-enrolled", "First run: no passkey enrolled", { kind: "none" }, false),
];

export const PENDING_EDGE_STORIES: readonly Story[] = [
  {
    ...pending("pending", "", {
      ok: true,
      rows: PENDING_ROWS.map((row) => ({
        ...row,
        headline: { ...row.headline, agent: LONG_AGENT_NAME, place: LONG_ALIAS },
      })),
    }),
    state: "long-values",
    label: "A long agent name and a 64-character account alias",
  },

  // Approvals list, live: what the page shows when it can't stay current on its own.
  {
    ...pending("pending", "", { ok: true, rows: PENDING_ROWS }),
    state: "live-stale",
    label: "The live stream is down: how fresh the list is, and Refresh",
    liveState: "stale",
  },
  {
    ...pending("pending", "", { ok: true, rows: PENDING_ROWS }),
    state: "live-offline",
    label: "Offline: the same line, in the warning colour",
    liveState: "offline",
  },
  {
    ...pending("pending", "", { ok: true, rows: PENDING_ROWS }),
    state: "live-new-arrived",
    label: "A fourth request arrived while you were typing: the banner shows, the list waits",
    waiting: 4,
    bannerForced: true,
    liveState: "stale",
  },
];
