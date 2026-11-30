import type { CeremonyCallback } from "../ceremony.ts";
import type { Html } from "../html.ts";
import type { FormTarget, NavId, PageProps, PauseNotice, Viewer } from "../layout.ts";
import { NOW } from "./fixtures.ts";

/**
 * The preview harness's stories: every component in every state the
 * acceptance criteria name, plus a few extra edge states. A story is pure
 * data plus a render function over fixture props.
 */

/** The six states every component must render in. */
export const REQUIRED_STATES = [
  "pending",
  "approved",
  "denied",
  "expired",
  "paused",
  "error",
] as const;
export type RequiredState = (typeof REQUIRED_STATES)[number];

export const COMPONENTS = [
  { id: "approval-request", name: "ApprovalRequest" },
  { id: "pending-list", name: "PendingList" },
  { id: "pause-control", name: "PauseControl" },
  { id: "standing-approvals", name: "StandingApprovalList" },
  { id: "sign-in-oidc", name: "Sign-in (OIDC)" },
  { id: "sign-in-passkey", name: "Sign-in (passkey)" },
] as const;

/**
 * Whole pages beyond the six-state components: each in the states it really
 * has (fresh, busy, needs you, empty), not the approval lifecycle.
 */
export const PAGES = [
  { id: "home", name: "Home" },
  { id: "activity", name: "Activity" },
  { id: "agents", name: "Agents" },
  { id: "connections", name: "Connections" },
  { id: "devices", name: "Devices" },
  { id: "grants", name: "Grants" },
  { id: "people", name: "People" },
  { id: "modes", name: "Modes" },
  { id: "rules", name: "Rules" },
  { id: "rule-history", name: "Rule history" },
  { id: "welcome", name: "Welcome" },
  { id: "enroll", name: "Enroll" },
  { id: "connect", name: "Connect an app (OAuth)" },
  { id: "connection-request", name: "Connection request" },
  { id: "rename-request", name: "Rename request" },
  { id: "rule-proposal", name: "Rule change" },
  { id: "approval-task", name: "Approval: part of a longer task" },
  { id: "approvals-inbox", name: "Approvals with requests and rule changes" },
  { id: "error", name: "Error pages" },
] as const;
export type ComponentId = (typeof COMPONENTS)[number]["id"] | (typeof PAGES)[number]["id"];

export interface Story {
  component: ComponentId;
  /** A required state, or an extra edge state such as `org-ask`. */
  state: RequiredState | string;
  /**
   * What this state means for the component. For components without an
   * approval lifecycle (pause, standing, rules, sign-in) a required state maps
   * to its nearest meaning there, and the label says which.
   */
  label: string;
  title: string;
  viewer: Viewer | null;
  current?: NavId;
  pause?: PauseNotice | null;
  /** A focus page (the agent consent screen): no header or tabs. */
  focus?: boolean;
  /** Stand-in safe-area insets, to show the installed app on a phone. */
  safeArea?: PageProps["safeArea"];
  /** What waits for the viewer: the menu badge, title, favicon dot and banner. */
  waiting?: number;
  /** The live line's state, for the stale and offline stories. */
  liveState?: PageProps["liveState"];
  /** Show the banner as if the count changed while the page was open. */
  bannerForced?: boolean;
  body: () => Html;
  /** The page's own script beyond the ceremony stand-ins, if it needs no server. */
  script?: string;
}

/** Preview handlers only announce what would start; none of them decides anything. */
export const PREVIEW_CEREMONY = {
  decide: { handler: "decide" },
  resume: { handler: "resume" },
  signIn: { handler: "signIn" },
} as const satisfies Record<string, CeremonyCallback>;

export const ALICE: Viewer = { name: "alice", role: "member", csrfToken: "preview" };
export const ADMIN: Viewer = { name: "dana", role: "admin", csrfToken: "preview" };

export const form = (action: string): FormTarget => ({ action, csrfToken: "preview-csrf-token" });
export const LOAD_ERROR = "The store didn't answer within 5 seconds (SQLITE_BUSY).";

export const DAY = 86_400_000;
export const ago = (ms: number) => new Date(NOW.getTime() - ms);

/** Stress values for middle ellipsis. */
export const LONG_AGENT_NAME = "claude-code-heel-on-michaels-work-laptop-2";
export const LONG_ALIAS = "github-tambo-ai-charming-and-heel-monorepo-fine-grained-read-only";

/** Safe-area insets of a phone with a notch and home indicator, as an installed app sees them. */
export const IPHONE_PORTRAIT = { top: 47, right: 0, bottom: 34, left: 0 } as const;
export const IPHONE_LANDSCAPE = { top: 0, right: 47, bottom: 21, left: 47 } as const;

export const pageStory = (
  component: ComponentId,
  state: string,
  label: string,
  title: string,
  current: NavId | undefined,
  body: () => Html,
  viewer: Viewer | null = ADMIN,
): Story => ({
  component,
  state,
  label,
  title,
  viewer,
  ...(current !== undefined && { current }),
  body,
});
