/**
 * What heel tells the owner about an account they chose to run outside the
 * sandbox (`--no-sandbox`, ADR 0011): when they connect it, and at every start.
 */
export function outsideSandboxWarning(alias: string): string {
  return `${alias} runs outside the sandbox. It can read heel's files, including the vault, and it gets its credential itself.`;
}
