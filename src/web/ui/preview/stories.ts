import { MENU_RESET_SCRIPT } from "../approval-request.ts";
import type { Html } from "../html.ts";
import { page, type Theme } from "../layout.ts";
import type { BannerMode } from "../waiting.ts";
import { ACCOUNT_STORIES } from "./account-stories.ts";
import { ACTIVITY_STORIES } from "./activity-stories.ts";
import { AGENT_STORIES } from "./agent-stories.ts";
import { APPROVAL_STORIES } from "./approval-stories.ts";
import { PENDING_EDGE_STORIES, STORIES } from "./component-stories.ts";
import { CONNECTION_STORIES } from "./connection-stories.ts";
import { DELIVERY_STORIES } from "./delivery-stories.ts";
import { SETTINGS_EDGE_STORIES } from "./edge-stories.ts";
import { HIDDEN_STORIES } from "./hidden-stories.ts";
import { HOME_STORIES } from "./home-stories.ts";
import { OFF_MENU_STORIES } from "./off-menu-stories.ts";
import { RENAME_STORIES } from "./rename-stories.ts";
import { RULES_EDGE_STORIES } from "./rules-edge-stories.ts";
import { SETTINGS_STORIES } from "./settings-stories.ts";
import type { Story } from "./story.ts";
import { WITH_RULES_STORIES } from "./with-rules-stories.ts";

export const PREVIEW_CEREMONY_SCRIPT = `
(() => {
  const announce = ({ intent, binding, options, status }) => {
    if (status) status.textContent = "Preview: the " + intent + " passkey ceremony would start here, bound to " + JSON.stringify(binding) + (Object.keys(options).length ? " with " + JSON.stringify(options) : "") + ". Nothing was decided.";
  };
  const names = ["decide", "resume", "signIn", "addDevice", "applyRules", "approveConnection", "approveConnectionWithRules", "connect", "enroll", "grant", "manageAccount", "manageAgent", "managePeople", "mode", "saveRules"];
  window.heelCeremony = Object.fromEntries(names.map((name) => [name, announce]));
  ${MENU_RESET_SCRIPT}
})();
`;

/** Every story the harness serves: components, then pages. */
export const ALL_STORIES: readonly Story[] = [
  ...STORIES,
  ...PENDING_EDGE_STORIES,
  ...HOME_STORIES,
  ...ACTIVITY_STORIES,
  ...AGENT_STORIES,
  ...CONNECTION_STORIES,
  ...ACCOUNT_STORIES,
  ...SETTINGS_STORIES,
  ...OFF_MENU_STORIES,
  ...SETTINGS_EDGE_STORIES,
  ...RULES_EDGE_STORIES,
  ...HIDDEN_STORIES,
  ...APPROVAL_STORIES,
  ...RENAME_STORIES,
  ...WITH_RULES_STORIES,
  ...DELIVERY_STORIES,
];

export function findStory(component: string, state: string): Story | undefined {
  return ALL_STORIES.find((s) => s.component === component && s.state === state);
}

/**
 * A story as the full page the human plane would send. `bannerMode` picks
 * the waiting banner's variant (`?banner=everywhere` in the harness).
 */
export function renderStory(story: Story, theme: Theme, bannerMode?: BannerMode): Html {
  return page({
    title: story.title,
    viewer: story.viewer,
    ...(story.current !== undefined && { current: story.current }),
    ...(story.focus === true && { focus: true }),
    ...(story.safeArea !== undefined && { safeArea: story.safeArea }),
    ...(story.waiting !== undefined && { waiting: story.waiting }),
    ...(story.liveState !== undefined && { liveState: story.liveState }),
    ...(story.bannerForced === true && { bannerForced: true }),
    ...(bannerMode !== undefined && { bannerMode }),
    liveStream: false,
    pause: story.pause ?? null,
    theme,
    body: story.body(),
    script: storyScript(story),
  });
}

/** The ceremony stand-ins, then the story's own script if it has one. */
function storyScript(story: Story): string {
  if (!story.script) return PREVIEW_CEREMONY_SCRIPT;
  return `${PREVIEW_CEREMONY_SCRIPT}\n${story.script}`;
}
