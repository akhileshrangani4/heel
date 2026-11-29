import { normalizeGh } from "../../src/definitions/cli/gh.ts";

export const gh = (...args: string[]) => normalizeGh(["gh", ...args]);
