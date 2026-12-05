import { fileURLToPath } from "node:url";

/**
 * The folder of the heel package running, at its real path: `src/cli` in a
 * checkout and `dist/cli` in the package are both two levels down, and Node
 * gives modules their real paths, so npm's `bin/heel` link is already followed.
 */
export function ownPackageDir(): string {
  return fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, "");
}
