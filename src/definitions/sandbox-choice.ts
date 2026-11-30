/**
 * Whether an account runs outside heel's sandbox: a CLI account or a local
 * MCP server its owner connected with `--no-sandbox` (ADR 0011). Nothing else
 * sets it, and nothing falls back to it when the sandbox can't run. Every
 * place that runs such an account, and every place that lists one, asks this.
 */
export function runsOutsideSandbox(settings: Record<string, unknown>): boolean {
  const transport = settings["transport"];
  if (transport !== "cli" && transport !== "stdio") return false;
  return settings["noSandbox"] === true;
}

/** What heel says next to such an account wherever it lists it. */
export const OUTSIDE_SANDBOX = "runs outside the sandbox";
