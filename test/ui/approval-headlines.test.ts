import { describe, expect, it } from "vitest";
import { toHtmlString } from "../../src/web/ui/html.ts";
import { findStory, renderStory } from "../../src/web/ui/preview/stories.ts";

/** The page's one h1, as text. */
function headline(component: string, state: string): string {
  const story = findStory(component, state);
  if (story === undefined) throw new Error(`no story ${component}/${state}`);
  const page = toHtmlString(renderStory(story, "light"));
  const h1 = /<h1 class="ap-title">([\s\S]*?)<\/h1>/.exec(page)?.[1] ?? "";
  return h1
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

describe("approval headlines name what the passkey approves in full", () => {
  it("I-57: a rename headline shows both 64-character names whole", () => {
    const from = "a-very-long-agent-name-from-a-workstation-hostname-and-its-clien";
    const to = "a-very-long-agent-name-from-a-workstation-hostname-and-its-c-two";
    expect(headline("rename-request", "long")).toBe(`${from} wants to be called ${to}`);
  });

  it("I-57: a connection headline shows an MCP server's whole host", () => {
    expect(headline("connection-request", "stress-mcp")).toMatch(
      / wants to connect the MCP server at mcp\.internal-tools\.example-company-with-a-long-name\.com$/,
    );
  });
});
