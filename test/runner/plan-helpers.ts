import { planSandbox } from "../../src/runner/plan.ts";
import { type BwrapHost, type SandboxSpec, SandboxSpecError } from "../../src/runner/spec.ts";

export const HOST: BwrapHost = {
  kind: "bwrap",
  bwrap: "/usr/bin/bwrap",
  prlimit: "/usr/bin/prlimit",
  node: "/opt/node/bin/node",
  relay: "/opt/heel/src/runner/relay.ts",
  arch: "x64",
  systemDirs: [
    { path: "/bin", kind: "symlink", target: "usr/bin" },
    { path: "/lib64", kind: "dir" },
  ],
};
export const SECCOMP = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
export const TOKEN = "ghp_planTestCredential0123456789";
export const SPEC: SandboxSpec = {
  binary: "/usr/bin/gh",
  args: ["pr", "view", "12"],
  workRoot: "/srv/agents/ci-bot",
  cwd: "/srv/agents/ci-bot/web",
  secretEnv: { GH_TOKEN: TOKEN },
};

export function plan(spec: Partial<SandboxSpec>, egressSocket?: string) {
  return planSandbox(HOST, { ...SPEC, ...spec }, SECCOMP, egressSocket);
}

export function refusal(spec: Partial<SandboxSpec>, egressSocket?: string): string {
  try {
    plan(spec, egressSocket);
  } catch (error) {
    if (error instanceof SandboxSpecError) return error.message;
    throw error;
  }
  throw new Error("expected the spec to be refused");
}

/** The value after each occurrence of `flag` in the options. */
export function valuesAfter(options: readonly string[], flag: string, count = 1): string[][] {
  return options.flatMap((option, i) => {
    if (option !== flag) return [];
    return [options.slice(i + 1, i + 1 + count)];
  });
}
