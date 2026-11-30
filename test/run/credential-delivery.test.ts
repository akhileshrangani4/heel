import { describe, expect, it } from "vitest";
import { credentialSpec } from "../../src/definitions/cli/credential-spec.ts";
import { npmRegistryKey, npmUserConfig } from "../../src/definitions/cli/npm.ts";
import { cliSettings } from "../../src/definitions/cli/settings.ts";
import { CredentialDeliveryRefused } from "../../src/definitions/credential-delivery.ts";
import { planSandbox } from "../../src/runner/plan.ts";
import type { BwrapHost, SandboxNetwork } from "../../src/runner/spec.ts";
import { cliPipeline } from "../helpers/cli-pipeline.ts";
import { allowAll, LEGACY_CLI, TOKEN } from "./credential-delivery-helpers.ts";

function egressOf(network: SandboxNetwork | undefined) {
  if (network?.kind === "egress") return network;
  return undefined;
}

/**
 * Credential delivery for local MCP servers and CLIs other than gh (spec:
 * CLI runner, "Credential delivery"): with credential hosts the program gets
 * a placeholder (npm, in the user config heel writes too); without them the
 * credential goes into its environment only when the operator chose that
 * (`--credential-delivery env`), and otherwise every call is refused, with
 * the commands that fix it. Accounts stored before the choice existed load
 * fine and land in the refused case.
 */

const HOST: BwrapHost = {
  kind: "bwrap",
  bwrap: "/usr/bin/bwrap",
  prlimit: "/usr/bin/prlimit",
  node: "/opt/node/bin/node",
  relay: "/opt/heel/src/runner/relay.ts",
  arch: "x64",
  systemDirs: [],
};

describe("a CLI whose credential would go into its environment, unchosen", () => {
  it("is refused before any rule, naming both fixes, and nothing starts", async () => {
    const h = cliPipeline({
      owner: allowAll("terraform"),
      settings: LEGACY_CLI,
      credential: TOKEN,
    });
    const answer = await h.run({ argv: ["terraform", "plan"], cwd: h.repo });
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ status: "denied", reason: "credential_delivery" });
    const message = String(answer.body["message"]);
    expect(message).toContain(
      'account "github" would put its credential in its CLI\'s environment',
    );
    expect(message).toContain(
      "heel account set github --credential-host <host> --credential-auth bearer|basic|header:<Name>",
    );
    expect(message).toContain("heel account set github --credential-delivery env");
    expect(h.started).toEqual([]);
    expect(JSON.stringify(answer.body)).not.toContain(TOKEN);
  });

  it("loads with the new fields defaulted, so nothing crashes on an old row", () => {
    expect(cliSettings(LEGACY_CLI)).toMatchObject({
      credentialHosts: [],
      credentialAuth: null,
      credentialDelivery: null,
    });
  });

  it("can't get a sandbox spec either: the spec builder refuses it too", () => {
    const settings = cliSettings(LEGACY_CLI);
    if (settings === null) throw new Error("bad settings");
    expect(() =>
      credentialSpec(settings, TOKEN, async () => TOKEN, undefined, "terraform"),
    ).toThrow(CredentialDeliveryRefused);
  });
});

describe("--credential-delivery env, the escape hatch", () => {
  it("runs the CLI with the credential in its variable, as before", async () => {
    const h = cliPipeline({
      owner: allowAll("terraform"),
      settings: { ...LEGACY_CLI, credentialDelivery: "env" },
      credential: TOKEN,
    });
    const answer = await h.run({ argv: ["terraform", "plan"], cwd: h.repo });
    expect(answer.body["status"]).toBe("ran");
    const [spec] = h.started;
    expect(spec?.secretEnv).toEqual({ TF_TOKEN: TOKEN });
    expect(spec?.network).toEqual({ kind: "egress", allow: ["app.terraform.io"] });
  });

  it("I-78: is refused before any rule under Seatbelt (macOS), and nothing starts", async () => {
    const h = cliPipeline({
      owner: allowAll("terraform"),
      settings: { ...LEGACY_CLI, credentialDelivery: "env" },
      credential: TOKEN,
      host: { kind: "seatbelt", sandboxExec: "/usr/bin/sandbox-exec", node: "/n", protect: [] },
    });
    const answer = await h.run({ argv: ["terraform", "plan"], cwd: h.repo });
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ status: "denied", reason: "credential_delivery" });
    expect(String(answer.body["message"])).toContain("on macOS any program of heel's user");
    expect(h.started).toEqual([]);
    expect(JSON.stringify(answer.body)).not.toContain(TOKEN);
  });
});

describe("a CLI with credential hosts", () => {
  it("gets a placeholder in its variable, and heel's proxy the credential for those hosts", async () => {
    const h = cliPipeline({
      owner: allowAll("terraform"),
      settings: {
        ...LEGACY_CLI,
        egress: ["app.terraform.io", "registry.terraform.io"],
        credentialHosts: ["app.terraform.io"],
        credentialAuth: "bearer",
        credentialDelivery: "proxy",
      },
      credential: TOKEN,
    });
    const answer = await h.run({ argv: ["terraform", "plan"], cwd: h.repo });
    expect(answer.body["status"]).toBe("ran");
    const [spec] = h.started;
    if (spec === undefined) throw new Error("nothing started");
    expect(spec.secretEnv).toBeUndefined();
    const placeholder = spec.env?.["TF_TOKEN"];
    expect(placeholder).toMatch(/^heel-placeholder-[0-9a-f]+$/);
    const network = egressOf(spec.network);
    expect(network?.allow).toEqual(["app.terraform.io", "registry.terraform.io"]);
    expect(network?.inject).toMatchObject({
      hosts: ["app.terraform.io"],
      auth: { type: "authorization", schemes: ["bearer"] },
      placeholder,
    });
    expect(await network?.inject?.credential()).toBe(TOKEN);
    // The host-side scrub still knows it, in case an upstream echoes it.
    expect(spec.secrets).toContain(TOKEN);
  });
});

describe("npm with credential hosts", () => {
  const NPM = {
    transport: "cli",
    command: "npm",
    bin: "/usr/bin/npm",
    egress: ["registry.npmjs.org", "npm.internal.example:8443"],
    credentialEnv: null,
    credentialHosts: ["registry.npmjs.org", "npm.internal.example:8443"],
    credentialAuth: "bearer",
    credentialDelivery: "proxy",
  };

  it("gets a user config whose token for each credential host is the placeholder, and the CA bundle as cafile", async () => {
    const h = cliPipeline({ owner: allowAll("npm"), settings: NPM, credential: TOKEN });
    const answer = await h.run({ argv: ["npm", "whoami"], cwd: h.repo });
    expect(answer.body["status"]).toBe("ran");
    const [spec] = h.started;
    if (spec === undefined) throw new Error("nothing started");
    const network = egressOf(spec.network);
    const placeholder = network?.inject?.placeholder ?? "";
    expect(placeholder).toMatch(/^heel-placeholder-/);
    expect(spec.env).toEqual({ NPM_CONFIG_USERCONFIG: "/heel/run/npmrc" });
    expect(spec.files).toEqual([
      {
        name: "npmrc",
        content:
          "; Written by heel. The tokens here are placeholders: heel adds the real one on the wire.\n" +
          `//registry.npmjs.org/:_authToken=${placeholder}\n` +
          `//npm.internal.example:8443/:_authToken=${placeholder}\n` +
          "cafile=/heel/run/ca.pem\n",
      },
    ]);
    expect(network?.inject?.auth).toEqual({ type: "authorization", schemes: ["bearer"] });

    // The plan mounts it read-only at /heel/run/npmrc, and nothing in the sandbox can set the variable otherwise.
    const plan = planSandbox(HOST, spec, new Uint8Array(8), "/tmp/heel-egress/egress.sock", "PEM");
    expect(plan.options.join(" ")).toContain("/heel/run/npmrc");
    expect(plan.options.join("\0")).toContain("--setenv\0NPM_CONFIG_USERCONFIG\0/heel/run/npmrc");
    expect(plan.options.join("\0")).toContain("--setenv\0NODE_EXTRA_CA_CERTS\0/heel/run/ca.pem");
  });

  it("puts the placeholder in a credential variable too, for a project .npmrc that reads NPM_TOKEN", async () => {
    const h = cliPipeline({
      owner: allowAll("npm"),
      settings: { ...NPM, credentialEnv: "NPM_TOKEN" },
      credential: TOKEN,
    });
    await h.run({ argv: ["npm", "ci"], cwd: h.repo });
    const [spec] = h.started;
    const network = egressOf(spec?.network);
    expect(spec?.env).toEqual({
      NPM_TOKEN: network?.inject?.placeholder,
      NPM_CONFIG_USERCONFIG: "/heel/run/npmrc",
    });
  });

  it("keys each host the way npm looks it up: no port for 443, brackets for IPv6", () => {
    expect(npmRegistryKey("registry.npmjs.org")).toBe("//registry.npmjs.org/");
    expect(npmRegistryKey("registry.npmjs.org:443")).toBe("//registry.npmjs.org/");
    expect(npmRegistryKey("127.0.0.1:4873")).toBe("//127.0.0.1:4873/");
    expect(npmRegistryKey("[::1]:4873")).toBe("//[::1]:4873/");
    expect(npmUserConfig(["a.example"], "heel-placeholder-00")).toContain(
      "//a.example/:_authToken=heel-placeholder-00\n",
    );
  });
});
