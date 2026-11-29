import { describe, expect, it } from "vitest";
import { servedPorts, setUpTailscale } from "../../src/cli/tailscale.ts";
import { fakeTailscale, NAME, otherService, serveCalls, serving } from "./fake-tailscale.ts";

function problemOf(set: Awaited<ReturnType<typeof setUpTailscale>>): string {
  if (set.ok) return "";
  return set.message;
}

describe("approving over Tailscale (2.7)", () => {
  it("serves both planes on 443 and 8443 when they're free", async () => {
    const { exec, calls } = fakeTailscale();
    const set = await setUpTailscale(exec, { agent: 7300, human: 7301 });
    expect(set).toEqual({
      ok: true,
      addresses: {
        approvals: "https://heel-box.tail1234.ts.net",
        agents: "https://heel-box.tail1234.ts.net:8443",
      },
    });
    expect(calls.slice(1)).toEqual([
      ["tailscale", "serve", "status", "--json"],
      ["tailscale", "serve", "--bg", "--https=443", "http://127.0.0.1:7301"],
      ["tailscale", "serve", "--bg", "--https=8443", "http://127.0.0.1:7300"],
    ]);
  });

  it("says what to do when Tailscale is missing, signed out, nameless or without HTTPS", async () => {
    const problem = async (status: { code: number; output: string }) => {
      const set = await setUpTailscale(fakeTailscale(status).exec, { agent: 7300, human: 7301 });
      return problemOf(set);
    };
    expect(await problem({ code: 127, output: "" })).toMatch(/isn't installed.*tailscale up/);
    expect(
      await problem({ code: 0, output: JSON.stringify({ BackendState: "NeedsLogin" }) }),
    ).toMatch(/isn't connected \(NeedsLogin\)/);
    expect(
      await problem({ code: 0, output: JSON.stringify({ BackendState: "Running", Self: {} }) }),
    ).toMatch(/MagicDNS/);
    expect(
      await problem({
        code: 0,
        output: JSON.stringify({
          BackendState: "Running",
          Self: { DNSName: "a.b.ts.net." },
          CertDomains: [],
        }),
      }),
    ).toMatch(/HTTPS certificates/);
  });

  it("moves to a free port when another service has 443, and never touches it", async () => {
    const busy = fakeTailscale(undefined, otherService(443));
    const set = await setUpTailscale(busy.exec, { agent: 7300, human: 7301 });
    expect(set).toEqual({
      ok: true,
      addresses: { approvals: `https://${NAME}:7443`, agents: `https://${NAME}:8443` },
      note: "Tailscale already serves something else on port 443, so heel used ports 7443 (approvals) and 8443 (agents).",
    });
    expect(serveCalls(busy.calls)).toEqual([
      ["tailscale", "serve", "--bg", "--https=7443", "http://127.0.0.1:7301"],
      ["tailscale", "serve", "--bg", "--https=8443", "http://127.0.0.1:7300"],
    ]);
    expect(busy.state.Web?.[`${NAME}:443`]).toEqual(otherService(443).Web?.[`${NAME}:443`]);

    // Both taken: the ports from the setup note.
    const both = await setUpTailscale(fakeTailscale(undefined, otherService(443, 8443)).exec, {
      agent: 7300,
      human: 7301,
    });
    expect(both).toMatchObject({
      ok: true,
      addresses: { approvals: `https://${NAME}:7443`, agents: `https://${NAME}:7444` },
      note: "Tailscale already serves something else on ports 443 and 8443, so heel used ports 7443 (approvals) and 7444 (agents).",
    });
  });

  it("counts TCP forwards, foreground serves, other paths and other names as taken", async () => {
    const ports = { agent: 7300, human: 7301 };
    const served = (config: unknown) => servedPorts(JSON.stringify(config), NAME, ports);
    expect(served({ TCP: { "443": { TCPForward: "127.0.0.1:22" } } })?.get(443)).toBe("other");
    expect(served({ Foreground: { abc: serving([443, "http://127.0.0.1:7301"]) } })?.get(443)).toBe(
      "other",
    );
    expect(
      served({
        TCP: { "443": { HTTPS: true } },
        Web: {
          [`${NAME}:443`]: {
            Handlers: { "/": { Proxy: "http://127.0.0.1:7301" }, "/x": { Proxy: "http://a" } },
          },
        },
      })?.get(443),
    ).toBe("other");
    expect(served(serving([443, "http://127.0.0.1:7301/"]))?.get(443)).toBe("approvals");
    expect(
      served({
        Web: {
          "old-name.tail1234.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:7301" } } },
        },
      })?.get(443),
    ).toBe("other");
    expect(served({ TCP: { "443": { HTTPS: true } } })?.get(443)).toBe("other");
    // Nothing served prints `null`, and a version warning may follow the JSON.
    expect(servedPorts("null\n", NAME, ports)).toEqual(new Map());
    expect(
      servedPorts(
        `${JSON.stringify(serving([8443, "http://127.0.0.1:7300"]))}\nWarning: client version "1.90.1" != tailscaled server version "1.88.0"`,
        NAME,
        ports,
      ),
    ).toEqual(new Map([[8443, "agents"]]));
    expect(servedPorts("not json", NAME, ports)).toBeNull();
  });

  it("reruns without changing anything once heel is served, even on moved ports", async () => {
    const ours = serving([443, "http://127.0.0.1:7301"], [8443, "http://127.0.0.1:7300"]);
    const again = fakeTailscale(undefined, ours);
    expect(await setUpTailscale(again.exec, { agent: 7300, human: 7301 })).toEqual({
      ok: true,
      addresses: { approvals: `https://${NAME}`, agents: `https://${NAME}:8443` },
    });
    expect(serveCalls(again.calls)).toEqual([]);

    // A first run moved heel to 7443 and 7444; the rerun finds it there.
    const moved = fakeTailscale(undefined, otherService(443, 8443));
    const first = await setUpTailscale(moved.exec, { agent: 7300, human: 7301 });
    moved.calls.length = 0;
    expect(await setUpTailscale(moved.exec, { agent: 7300, human: 7301 })).toEqual(first);
    expect(serveCalls(moved.calls)).toEqual([]);

    // heel.yaml's address keeps its port, even once 443 is free again: a passkey is tied to it.
    const freed = fakeTailscale(undefined, {});
    const kept = await setUpTailscale(
      freed.exec,
      { agent: 7300, human: 7301 },
      { configured: { approvals: `https://${NAME}:7443`, agents: `https://${NAME}:7444` } },
    );
    expect(kept).toEqual({
      ok: true,
      addresses: { approvals: `https://${NAME}:7443`, agents: `https://${NAME}:7444` },
    });
    expect(serveCalls(freed.calls).map((c) => c[3])).toEqual(["--https=7443", "--https=7444"]);
  });

  it("changes nothing and says exactly what to run when it can't pick ports safely", async () => {
    const ports = { agent: 7300, human: 7301 };
    // It can't see what's served.
    const blind = fakeTailscale(undefined, "permission denied");
    const unread = await setUpTailscale(blind.exec, ports, { configPath: "/h/heel.yaml" });
    expect(problemOf(unread)).toContain(
      [
        "To set it up yourself, run:",
        "  tailscale serve --bg --https=443 http://127.0.0.1:7301",
        "  tailscale serve --bg --https=8443 http://127.0.0.1:7300",
        "then set these in /h/heel.yaml, and restart heel if it's running:",
        `  public_url: https://${NAME}`,
        `  agent_public_url: https://${NAME}:8443`,
      ].join("\n"),
    );
    expect(problemOf(unread)).toMatch(/couldn't read.*permission denied/);
    expect(serveCalls(blind.calls)).toEqual([]);

    // heel.yaml has the approval page on 443, and something else holds it now.
    const pinned = fakeTailscale(undefined, otherService(443));
    const stuck = await setUpTailscale(pinned.exec, ports, {
      configured: { approvals: `https://${NAME}/`, agents: null },
      configPath: "/h/heel.yaml",
    });
    expect(problemOf(stuck)).toMatch(
      /\/h\/heel\.yaml has public_url on port 443, but Tailscale serves something else there.*tailscale serve --https=443 off.*passkey/,
    );
    expect(serveCalls(pinned.calls)).toEqual([]);

    // Tailscale refuses to serve: the commands to run by hand, on the ports heel picked.
    const refused = fakeTailscale(
      undefined,
      otherService(443),
      "Access denied: serve config denied",
    );
    const denied = await setUpTailscale(refused.exec, ports);
    expect(problemOf(denied)).toContain("Access denied");
    expect(problemOf(denied)).toContain(
      "  tailscale serve --bg --https=7443 http://127.0.0.1:7301",
    );
    expect(problemOf(denied)).toContain(`  public_url: https://${NAME}:7443`);

    const blocked = fakeTailscale();
    const no = await setUpTailscale(blocked.exec, ports, { precheck: () => "no" });
    expect(no).toEqual({ ok: false, code: "blocked", message: "no" });
    expect(serveCalls(blocked.calls)).toEqual([]);
  });
});
