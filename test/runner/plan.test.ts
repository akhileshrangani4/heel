import { describe, expect, it } from "vitest";
import {
  RELAY_PORT,
  SANDBOX_EGRESS_SOCKET,
  SANDBOX_HOME,
  SANDBOX_RELAY,
} from "../../src/runner/layout.ts";
import { ARGS_FD, sandboxEnv, sandboxNoProxy, secretsOf } from "../../src/runner/plan.ts";
import { DEFAULT_LIMITS } from "../../src/runner/spec.ts";
import { isUnder } from "../../src/runner/validate-spec.ts";

import { HOST, plan, SPEC, TOKEN, valuesAfter } from "./plan-helpers.ts";

function writtenText(fd: ReturnType<typeof plan>["fds"][number] | undefined): string {
  if (fd?.kind === "write") return Buffer.from(fd.data).toString("utf8");
  return "";
}

describe("planSandbox", () => {
  it("I-34: the credential travels over fd 3, never on bwrap's command line", () => {
    const { argv, options, fds } = plan({});
    expect(argv.join("\0")).not.toContain(TOKEN);
    expect(argv.slice(0, 3)).toEqual(["--args", String(ARGS_FD), "--"]);
    expect(valuesAfter(options, "--setenv", 2)).toContainEqual(["GH_TOKEN", TOKEN]);
    const args = fds[0];
    expect(args?.fd).toBe(ARGS_FD);
    expect(writtenText(args)).toBe(options.map((option) => `${option}\0`).join(""));
  });

  it("I-30: runs the binary with its argv as given, never through a shell", () => {
    const { argv } = plan({ binary: "/usr/bin/sh", args: ["-c", "gh auth token; echo $GH_TOKEN"] });
    expect(argv.slice(-3)).toEqual(["/usr/bin/sh", "-c", "gh auth token; echo $GH_TOKEN"]);
    // prlimit is the sandbox's first program; the rest of the argv is passed through untouched.
    expect(argv.slice(3, 9)).toEqual([
      HOST.prlimit,
      "--core=0",
      `--data=${DEFAULT_LIMITS.memoryBytes}`,
      `--nproc=${DEFAULT_LIMITS.maxProcesses}`,
      "--",
      "/usr/bin/sh",
    ]);
  });

  it("unshares every namespace, clears the environment and dies with heel", () => {
    const { options } = plan({});
    for (const flag of [
      "--unshare-user",
      "--unshare-pid",
      "--unshare-ipc",
      "--unshare-uts",
      "--unshare-net",
      "--disable-userns",
      "--die-with-parent",
      "--new-session",
      "--clearenv",
    ]) {
      expect(options).toContain(flag);
    }
  });

  it("mounts the work root read-write, the rest of the root read-only, and starts in cwd", () => {
    const { options } = plan({});
    expect(valuesAfter(options, "--bind", 2)).toContainEqual([SPEC.workRoot, SPEC.workRoot]);
    expect(valuesAfter(options, "--remount-ro")).toContainEqual(["/"]);
    expect(valuesAfter(options, "--chdir")).toEqual([[SPEC.cwd]]);
    expect(valuesAfter(options, "--tmpfs")).toContainEqual([SANDBOX_HOME]);
  });

  it("binds a binary outside /usr read-only, and doesn't remount one inside it", () => {
    expect(
      valuesAfter(plan({ binary: "/opt/kubectl/kubectl" }).options, "--ro-bind", 2),
    ).toContainEqual(["/opt/kubectl/kubectl", "/opt/kubectl/kubectl"]);
    expect(valuesAfter(plan({}).options, "--ro-bind", 2)).not.toContainEqual([
      "/usr/bin/gh",
      "/usr/bin/gh",
    ]);
  });

  it("numbers the status, seccomp and file fds after the options fd", () => {
    const result = plan({ files: [{ name: "kubeconfig", content: "apiVersion: v1\n" }] });
    expect(result.fds.map((fd) => [fd.fd, fd.kind])).toEqual([
      [3, "write"],
      [4, "status"],
      [5, "write"],
      [6, "write"],
    ]);
    expect(result.statusFd).toBe(4);
    expect(valuesAfter(result.options, "--json-status-fd")).toEqual([["4"]]);
    expect(valuesAfter(result.options, "--seccomp")).toEqual([["5"]]);
    expect(valuesAfter(result.options, "--ro-bind-data", 2)).toEqual([
      ["6", "/heel/run/kubeconfig"],
    ]);
  });

  it("with egress, runs the relay first and mounts the proxy socket", () => {
    const result = plan(
      { network: { kind: "egress", allow: ["api.github.com"] } },
      "/run/heel/e/egress.sock",
    );
    expect(result.argv).toContain(SANDBOX_RELAY);
    expect(result.argv.slice(result.argv.indexOf(SANDBOX_RELAY) - 1)).toEqual([
      HOST.node,
      SANDBOX_RELAY,
      "--socket",
      SANDBOX_EGRESS_SOCKET,
      "--port",
      String(RELAY_PORT),
      "--",
      "/usr/bin/gh",
      "pr",
      "view",
      "12",
    ]);
    expect(valuesAfter(result.options, "--bind", 2)).toContainEqual([
      "/run/heel/e/egress.sock",
      SANDBOX_EGRESS_SOCKET,
    ]);
  });

  it("merges limits over the spec defaults", () => {
    expect(plan({ limits: { wallTimeMs: 5_000 } }).limits).toEqual({
      ...DEFAULT_LIMITS,
      wallTimeMs: 5_000,
    });
  });

  it("scrubs every credential value, once each", () => {
    expect(plan({ secrets: [TOKEN, "kube-token"] }).secrets).toEqual([TOKEN, "kube-token"]);
  });
});

describe("sandboxEnv", () => {
  it("is the caller's env plus credentials, with HOME, TMPDIR and PATH set by the runner", () => {
    expect(sandboxEnv({ ...SPEC, env: { GH_PROMPT_DISABLED: "1" } }, false)).toEqual({
      GH_PROMPT_DISABLED: "1",
      GH_TOKEN: TOKEN,
      HOME: SANDBOX_HOME,
      TMPDIR: "/tmp",
      PATH: "/usr/local/bin:/usr/bin:/bin",
    });
  });

  it("points both proxy spellings at the relay only with egress", () => {
    const proxy = `http://127.0.0.1:${RELAY_PORT}`;
    expect(sandboxEnv(SPEC, true)).toMatchObject({
      HTTPS_PROXY: proxy,
      https_proxy: proxy,
      NODE_USE_ENV_PROXY: "1",
      // Node's env proxy would otherwise send the sandbox's own loopback to heel's proxy.
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    });
  });

  it("leaves an allowlisted loopback address out of NO_PROXY: it's the host's, reached through the proxy", () => {
    const spec = { ...SPEC, network: { kind: "egress", allow: ["127.0.0.1:8443"] } } as const;
    expect(sandboxEnv(spec, true)).toMatchObject({ NO_PROXY: "localhost,::1" });
    expect(sandboxNoProxy(["[::1]:9", "localhost:80", "127.0.0.1"])).toBe("");
    expect(sandboxEnv(SPEC, false)).not.toHaveProperty("HTTPS_PROXY");
  });
});

describe("secretsOf", () => {
  it("collects credential env values and extra secrets, deduplicated, without empties", () => {
    expect(
      secretsOf({ ...SPEC, secretEnv: { A: "one", B: "", C: "one" }, secrets: ["two", "one"] }),
    ).toEqual(["one", "two"]);
  });
});

describe("isUnder", () => {
  it.each([
    ["/a/b", "/a", true],
    ["/a", "/a", true],
    ["/ab", "/a", false],
    ["/anything", "/", true],
  ] as const)("%s under %s is %s", (path, root, expected) => {
    expect(isUnder(path, root)).toBe(expected);
  });
});
