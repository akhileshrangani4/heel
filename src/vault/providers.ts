/**
 * The eight built-in providers. Outlook covers
 * both mail and calendar.
 */
export const BUILT_IN_PROVIDERS = [
  "gmail",
  "outlook",
  "google-calendar",
  "github",
  "slack",
  "linear",
  "notion",
  "stripe",
] as const;
export type BuiltInProvider = (typeof BUILT_IN_PROVIDERS)[number];

/** Built-in providers whose accounts sign in through heel's OAuth client, never with a pasted token. */
export const SIGNS_IN: ReadonlySet<string> = new Set(["gmail", "google-calendar", "outlook"]);

export function isBuiltInProvider(name: string): name is BuiltInProvider {
  return (BUILT_IN_PROVIDERS as readonly string[]).includes(name);
}

/** The provider an MCP passthrough account is stored under. */
export function mcpProvider(alias: string): string {
  return `mcp:${alias}`;
}

/** The provider a CLI account is stored under: its command, not its alias. */
export function cliProvider(command: string): string {
  return `cli:${command}`;
}

export function isMcpProvider(provider: string): boolean {
  return provider.startsWith("mcp:");
}

export function isHttpProvider(provider: string): boolean {
  return provider.startsWith("http:");
}

export function isCliProvider(provider: string): boolean {
  return provider.startsWith("cli:");
}
