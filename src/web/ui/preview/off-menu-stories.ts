import { connectPage } from "../connect.ts";
import { enrollPage } from "../enroll.ts";
import { errorPage } from "../error-page.ts";
import { welcomePage } from "../welcome.ts";
import { NOW } from "./fixtures.ts";

import { pageStory, type Story } from "./story.ts";

/** A focus page story: signed in, with no header or tabs. */
const focusStory = (...args: Parameters<typeof pageStory>): Story => ({
  ...pageStory(...args),
  focus: true,
});

const CONNECT_REQUEST = {
  clientId: "cli_preview",
  redirectUri: "https://claude.ai/api/mcp/auth_callback",
  codeChallenge: "challenge",
  state: "state",
  resource: "https://heel.example.com/mcp",
};

export const OFF_MENU_STORIES: readonly Story[] = [
  pageStory("welcome", "new", "Right after enrolling a passkey", "Welcome", "home", () =>
    welcomePage({ vapidPublicKey: "BPreviewVapidKey", devices: 0 }),
  ),

  // Enroll (signed out: the brand shell)
  pageStory(
    "enroll",
    "open",
    "A live one-time link",
    "Enroll a passkey",
    undefined,
    () => enrollPage({ kind: "open", token: "enr_preview", userName: "alice" }),
    null,
  ),
  pageStory(
    "enroll",
    "waiting",
    "A recovery link that works later",
    "Enroll a passkey",
    undefined,
    () =>
      enrollPage({
        kind: "waiting",
        userName: "alice",
        until: new Date(NOW.getTime() + 20 * 3_600_000),
      }),
    null,
  ),
  pageStory(
    "enroll",
    "invalid",
    "Used, unknown or expired link",
    "Enroll a passkey",
    undefined,
    () => enrollPage({ kind: "invalid" }),
    null,
  ),

  // Error pages (signed out or not, they show the same page)
  ...(
    [
      ["not-found", "Page not found", "The address may be mistyped or out of date."],
      ["stale-form", "This form is out of date", "Go back, reload the page and try again."],
      ["server-error", "Something went wrong", "Nothing was decided."],
    ] as const
  ).map(([state, title, message]) =>
    pageStory("error", state, title, title, undefined, () => errorPage({ title, message }), null),
  ),

  // Connect an app (OAuth consent)
  focusStory(
    "connect",
    "ask",
    "An AI app asks to connect as an agent",
    "Connect an app",
    undefined,
    () =>
      connectPage({
        kind: "ask",
        clientName: "Claude",
        redirectHost: "claude.ai",
        agentName: "claude-connector",
        newAgent: true,
        request: CONNECT_REQUEST,
        declineHref: "https://claude.ai/api/mcp/auth_callback?error=access_denied",
      }),
  ),
  focusStory(
    "connect",
    "reconnect",
    "An AI app that connected before signs in again",
    "Connect an app",
    undefined,
    () =>
      connectPage({
        kind: "ask",
        clientName: "Claude",
        redirectHost: "claude.ai",
        agentName: "mbp16",
        newAgent: false,
        request: CONNECT_REQUEST,
        declineHref: "https://claude.ai/api/mcp/auth_callback?error=access_denied",
      }),
  ),
  focusStory("connect", "invalid", "A broken connect link", "Connect an app", undefined, () =>
    connectPage({
      kind: "invalid",
      message: "The redirect address isn't registered for this app.",
    }),
  ),
];
