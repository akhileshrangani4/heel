import { describe, expect, it } from "vitest";
import { setupPrompt } from "../../src/gateway/mcp/setup-prompt.ts";
import { serviceActions } from "../../src/requests/actions.ts";

/**
 * The setup prompt names each service's writes by tool name (#257). They are
 * typed by hand, so this keeps them in step with the definitions: every name
 * listed must be a write tool of a service its line names.
 */

const PROVIDERS: Readonly<Record<string, string>> = {
  GitHub: "github",
  Gmail: "gmail",
  Outlook: "outlook",
  "Google Calendar": "google-calendar",
  Slack: "slack",
  Linear: "linear",
  Notion: "notion",
  Stripe: "stripe",
};

function writesOf(provider: string): Set<string> {
  const actions = serviceActions(provider) ?? [];
  return new Set(actions.filter((a) => !a.read).map((a) => a.tool));
}

/** The prompt's "- Service[, Service]: tool, tool (Service: tool)" lines. */
function listedLines(prompt: string): { providers: string[]; tools: string[] }[] {
  const lines = prompt.split("\n").filter((line) => /^\s+- [A-Z][A-Za-z ,]+: [a-z_]/.test(line));
  return lines.map((line) => {
    const providers = Object.entries(PROVIDERS)
      .filter(([label]) => line.includes(label))
      .map(([, provider]) => provider);
    const head = line.indexOf(":");
    const tools = line.slice(head + 1).match(/\b[a-z]+(?:_[a-z]+)*\b/g) ?? [];
    return { providers, tools };
  });
}

describe("setup prompt: the writes it names", () => {
  it("names only write tools the named services have", () => {
    const lines = listedLines(setupPrompt("https://heel.example.com/approvals"));
    expect(lines.length).toBeGreaterThanOrEqual(7);
    for (const { providers, tools } of lines) {
      expect(providers.length).toBeGreaterThan(0);
      const known = new Set(providers.flatMap((p) => [...writesOf(p)]));
      for (const tool of tools) expect(known, `${tool} (${providers.join(", ")})`).toContain(tool);
    }
  });
});
