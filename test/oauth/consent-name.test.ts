import { describe, expect, it } from "vitest";
import { addAgent, renameAgent } from "../../src/gateway/agents.ts";
import { findAgentByName } from "../../src/store/agents.ts";
import {
  AGENT_URL,
  type Browser,
  type HumanPlaneHarness,
  humanPlaneHarness,
  issued,
  PUBLIC_URL,
} from "../helpers/human-plane.ts";
import { plannedName, REDIRECT } from "./connector-setup.ts";

/**
 * The agent name on the OAuth consent page (#254): the person may change it,
 * the passkey signs it, and the agent is created with exactly that name.
 */

const NOW = new Date("2026-11-29T12:00:00Z");

function post(h: HumanPlaneHarness, as: Browser, path: string, body: unknown) {
  return h.fetch(path, {
    as,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** A signed-in owner and a registered client calling itself Claude, with its consent page. */
async function setUp() {
  const h = humanPlaneHarness();
  const owner = await h.signIn(await h.enroll());
  const registered = await h.fetch("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT] }),
  });
  const { client_id: clientId } = (await registered.json()) as { client_id: string };
  const request = {
    clientId,
    redirectUri: REDIRECT,
    codeChallenge: "c".repeat(43),
    state: "s1",
    resource: AGENT_URL.toString(),
  };
  const authorize = new URL("/oauth/authorize", PUBLIC_URL);
  for (const [key, value] of Object.entries({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: request.codeChallenge,
    code_challenge_method: "S256",
    state: request.state,
  })) {
    authorize.searchParams.set(key, value);
  }
  const page = async () =>
    (await h.fetch(authorize.pathname + authorize.search, { as: owner })).text();
  const connect = (agentName?: string) =>
    h.ceremony(
      owner,
      {
        url: "/oauth/authorize/challenge",
        body: { ...request, ...(agentName !== undefined && { agentName }) },
      },
      "/oauth/authorize/confirm",
    );
  const agent = (name: string) => findAgentByName(h.t.db, h.t.orgId, name);
  return { h, owner, request, page, connect, agent };
}

describe("the agent name on the consent page", () => {
  it("fills the field with the planned name and creates the agent with the name the person typed", async () => {
    const { page, connect, agent } = await setUp();
    expect(plannedName(await page())).toBe("claude");

    const done = await connect("mbp16");
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({
      ok: true,
      message: expect.stringContaining("mbp16"),
    });
    expect(agent("mbp16")).not.toBeNull();
    expect(agent("claude")).toBeNull();
  });

  it("I-56: the passkey signs the agent name, so a name changed after signing is refused", async () => {
    const { h, owner, request, agent } = await setUp();
    const signedFor = await post(h, owner, "/oauth/authorize/challenge", {
      ...request,
      agentName: "mbp16",
    });
    const { options } = await issued(signedFor);
    const swapped = await post(h, owner, "/oauth/authorize/challenge", {
      ...request,
      agentName: "evil",
    });
    const { challengeId } = await issued(swapped);

    // The answer signed for "mbp16" doesn't confirm the challenge that names "evil".
    const refused = await post(h, owner, "/oauth/authorize/confirm", {
      challengeId,
      response: owner.authenticator.assert(options, PUBLIC_URL.origin),
    });
    expect(refused.status).toBe(401);
    expect(agent("evil")).toBeNull();
    expect(agent("mbp16")).toBeNull();
  });

  it("I-56: a name sent beside the signed answer is ignored; the agent gets the signed one", async () => {
    const { h, owner, request, agent } = await setUp();
    const done = await h.ceremony(
      owner,
      { url: "/oauth/authorize/challenge", body: { ...request, agentName: "mbp16" } },
      "/oauth/authorize/confirm",
      { agentName: "evil" },
    );
    expect(done.status).toBe(200);
    expect(agent("mbp16")).not.toBeNull();
    expect(agent("evil")).toBeNull();
  });

  it("refuses a malformed name before asking for a passkey", async () => {
    const { connect, agent } = await setUp();
    const refused = await connect("not a name!");
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ ok: false, message: expect.any(String) });
    expect(agent("not a name!")).toBeNull();
  });

  it("I-76: refuses a retired name, on the page and at confirm, and creates nothing", async () => {
    const { h, owner, request, connect, agent } = await setUp();
    addAgent(h.t.db, { orgId: h.t.orgId, ownerId: h.t.ownerId, name: "laptop" }, NOW);
    expect(
      renameAgent(h.t.db, { orgId: h.t.orgId, from: "laptop", to: "mbp16" }, NOW),
    ).toMatchObject({
      ok: true,
    });

    const early = await connect("laptop");
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({
      ok: false,
      message: 'the name "laptop" is taken: another agent has it or had it',
    });

    // Free when signed, taken by the time the passkey answer arrives.
    const signed = await post(h, owner, "/oauth/authorize/challenge", {
      ...request,
      agentName: "desk",
    });
    const { challengeId, options } = await issued(signed);
    addAgent(h.t.db, { orgId: h.t.orgId, ownerId: h.t.ownerId, name: "desk" }, NOW);
    expect(
      renameAgent(h.t.db, { orgId: h.t.orgId, from: "desk", to: "desk-2" }, NOW),
    ).toMatchObject({
      ok: true,
    });
    const late = await post(h, owner, "/oauth/authorize/confirm", {
      challengeId,
      response: owner.authenticator.assert(options, PUBLIC_URL.origin),
    });
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({
      ok: false,
      message: expect.stringContaining("taken"),
    });
    expect(agent("desk")).toBeNull();
    expect(agent("desk-2")?.oauthClientId ?? null).toBeNull();
  });

  it("shows a known client's agent by name with no field, and keeps that agent", async () => {
    const { page, connect, agent } = await setUp();
    expect((await connect("mbp16")).status).toBe(200);
    const again = await page();
    expect(plannedName(again)).toBeUndefined();
    expect(again).toContain("as its agent <code>mbp16</code>.");

    // A typed name is ignored for a known client: renaming lives on the Agents page.
    expect((await connect("other")).status).toBe(200);
    expect(agent("other")).toBeNull();
    expect(agent("mbp16")).not.toBeNull();
  });
});
