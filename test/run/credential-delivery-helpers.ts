/** A low-entropy stand-in credential. */
export const TOKEN = "heel-test-token-aaaa";

/** A CLI account exactly as `heel connect cli` stored it before delivery was a choice. */
export const LEGACY_CLI = {
  transport: "cli",
  command: "terraform",
  bin: "/usr/bin/terraform",
  egress: ["app.terraform.io"],
  credentialEnv: "TF_TOKEN",
};

export const allowAll = (command: string) =>
  `rules:\n  - match: { command: ${command} }\n    then: allow\n`;
