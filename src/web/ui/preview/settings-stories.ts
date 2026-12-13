import { addDeviceControl } from "../devices.ts";
import { html } from "../html.ts";
import { type ModeRow, modesPage } from "../modes-page.ts";
import { peoplePage } from "../people.ts";
import { pushControl } from "../push-control.ts";

import { ALICE, form, pageStory, type Story } from "./story.ts";

const devices = (state: string, label: string, count: number, turnedOff: number | null) =>
  pageStory(
    "devices",
    state,
    label,
    "Devices",
    "devices",
    () =>
      html`<h1>Devices</h1>
      ${pushControl({
        vapidPublicKey: "BPreviewVapidKey",
        devices: { count, turnOff: form("/push/unsubscribe-all"), turnedOff },
      })}
      ${addDeviceControl()}`,
  );

const PEOPLE = [
  {
    id: "usr_dana",
    name: "dana",
    role: "admin" as const,
    email: "dana@example.com",
    disabled: false,
    passkeys: 2,
    retiredPasskeys: 0,
  },
  {
    id: "usr_alice",
    name: "alice",
    role: "member" as const,
    email: null,
    disabled: false,
    passkeys: 1,
    retiredPasskeys: 0,
  },
  {
    id: "usr_bo",
    name: "bo",
    role: "member" as const,
    email: "bo@example.com",
    disabled: true,
    passkeys: 0,
    retiredPasskeys: 0,
  },
];

const MODES: ModeRow[] = [
  { ownerId: "", label: "Everyone (org default)", mode: "enforce", effective: "enforce" },
  { ownerId: "usr_dana", label: "dana", mode: null, effective: "enforce" },
  { ownerId: "usr_alice", label: "alice", mode: "shadow", effective: "shadow" },
];

export const SETTINGS_STORIES: readonly Story[] = [
  devices("none", "No device gets notifications", 0, null),
  devices("several", "Three devices get notifications", 3, null),
  devices("turned-off", "Just turned off on every device", 0, 3),

  pageStory("people", "admin", "An admin sees everyone", "People", "people", () =>
    peoplePage({
      people: PEOPLE,
      viewerId: "usr_dana",
      admin: true,
      teamSignIn: false,
      saved: false,
    }),
  ),
  pageStory(
    "people",
    "member",
    "A member sees only themselves",
    "People",
    "people",
    () =>
      peoplePage({
        people: PEOPLE.slice(1, 2),
        viewerId: "usr_alice",
        admin: false,
        teamSignIn: false,
        saved: false,
      }),
    ALICE,
  ),
  pageStory("people", "saved", "Just saved", "People", "people", () =>
    peoplePage({
      people: PEOPLE,
      viewerId: "usr_dana",
      admin: true,
      teamSignIn: false,
      saved: true,
    }),
  ),

  pageStory("modes", "mixed", "Org enforces, one person watches", "Modes", "modes", () =>
    modesPage({
      rows: MODES,
      outcome: { kind: "none" },
      tighten: form("/modes/tighten"),
      watchFallback: false,
    }),
  ),
  pageStory("modes", "stricter-default", "Enforce overrides Watch", "Modes", "modes", () =>
    modesPage({
      rows: [
        { ownerId: "", label: "Everyone (org default)", mode: "enforce", effective: "enforce" },
        { ownerId: "usr_dana", label: "dana", mode: "shadow", effective: "enforce" },
      ],
      outcome: { kind: "none" },
      tighten: form("/modes/tighten"),
      watchFallback: false,
    }),
  ),
  pageStory("modes", "switched", "Just switched someone to Enforce", "Modes", "modes", () =>
    modesPage({
      rows: MODES,
      outcome: { kind: "switched", ownerId: "usr_alice", label: "alice", mode: "enforce" },
      tighten: form("/modes/tighten"),
      watchFallback: false,
    }),
  ),
];
