import { describe, expect, it } from "vitest";
import type { RuleFacts } from "../../src/core/rules/facts.ts";
import { allowedBy, args, facts, oneRule, type Row, rcpt, ruleSet, run, table } from "./helpers.ts";

describe("combining conditions", () => {
  table([
    {
      name: "every key must hold (AND)",
      match: "{ action: email.send, account: gmail-personal }",
      call: rcpt("a@x.com"),
      matches: false,
    },
    {
      name: "every key holds",
      match: "{ action: email.send, account: gmail-work }",
      call: rcpt("a@x.com"),
      matches: true,
    },
    {
      name: "operators on one key are ANDed",
      match: "{ recipients: { all_domain_in: [company.com], max: 1 } }",
      call: rcpt("a@company.com", "b@company.com"),
      matches: false,
    },
    { name: "an empty match matches every call", match: "{}", call: facts(), matches: true },
  ]);
});

describe("absent fields", () => {
  const absent: readonly Omit<Row, "matches">[] = [
    {
      name: "recipients on a GitHub call, even with max (true on an empty list)",
      match: "{ recipients: { max: 5 } }",
      call: facts({ account: "github", action: "github.merge", repo: "acme/web" }),
    },
    {
      name: "kind on a tool no built-in definition describes",
      match: "{ kind: read }",
      call: facts({ provider: "mcp:notes", tool: "list_notes" }),
    },
    {
      name: "repo on an email call",
      match: "{ repo: { matches: '.*' } }",
      call: rcpt("a@x.com"),
    },
    {
      name: "args path that isn't there",
      match: "{ args.to: { max: 5 } }",
      call: args({ cc: ["a@x.com"] }),
    },
    {
      name: "args path through a non-object",
      match: "{ args.to.address: { matches: '.*' } }",
      call: args({ to: "a@x.com" }),
    },
    {
      name: "args path to an inherited property",
      match: "{ args.constructor: { matches: '.*' } }",
      call: args({}),
    },
    {
      name: "argv on a call that isn't a CLI call",
      match: "{ argv: { max: 10 } }",
      call: facts(),
    },
    {
      name: "flags on a CLI call that didn't pass the flag",
      match: "{ flags.namespace: prod }",
      call: facts({ cli: { command: "kubectl", verb: "get", flags: {}, argv: ["get", "pods"] } }),
    },
    {
      name: "query on a call that isn't HTTP",
      match: "{ query.state: open }",
      call: facts(),
    },
    {
      name: "body when the body couldn't be parsed",
      match: "{ body.amount: { max: 100 } }",
      call: facts({ http: { method: "POST", path: "/v1/refunds", query: {} } }),
    },
  ];

  it("I-18: a check on an absent field doesn't match, whatever the operator", () => {
    for (const { name, match, call } of absent) {
      const evaluation = run(ruleSet({ owner: oneRule(match) }), call);
      expect(evaluation.verdict, name).toMatchObject({
        decision: "deny",
        reason: "no_rule_matched",
      });
    }
  });
});

describe("dotted paths", () => {
  const messages = (...ids: (string | null)[]) =>
    args({ messages: ids.map((id) => ({ ...(id !== null && { id }) })) });

  table([
    {
      name: "a path into an array checks every element",
      match: '{ args.messages.id: { one_of: ["1", "2"] } }',
      call: messages("1", "2"),
      matches: true,
    },
    {
      name: "one element outside the set fails one_of",
      match: '{ args.messages.id: { one_of: ["1"] } }',
      call: messages("1", "2"),
      matches: false,
    },
    {
      name: "any_of finds one element",
      match: '{ args.messages.id: { any_of: ["2"] } }',
      call: messages("1", "2"),
      matches: true,
    },
    {
      name: "an element missing the path fails an every-element check",
      match: '{ args.messages.id: { one_of: ["1"] } }',
      call: messages("1", null),
      matches: false,
    },
    {
      name: "an array at the end of the path is a list",
      match: "{ args.to: { max: 1 } }",
      call: args({ to: ["a@x.com", "b@x.com"] }),
      matches: false,
    },
    {
      name: "a boolean value",
      match: "{ args.draft: true }",
      call: args({ draft: true }),
      matches: true,
    },
  ]);
});

describe("CLI and HTTP fields", () => {
  const kubectl = (argv: string[], flags: Record<string, string | true>) =>
    facts({
      account: "prod",
      cli: { command: "kubectl", verb: argv[0] ?? "", flags, argv },
    });
  const http = (fields: Partial<NonNullable<RuleFacts["http"]>>) =>
    facts({ http: { method: "GET", path: "/", query: {}, ...fields } });

  table([
    {
      name: "command and verb",
      match: "{ command: kubectl, verb: { one_of: [get, describe, logs] } }",
      call: kubectl(["get", "pods"], {}),
      matches: true,
    },
    {
      name: "a flag's value",
      match: "{ command: kubectl, verb: delete, flags.namespace: prod }",
      call: kubectl(["delete", "pod", "x"], { namespace: "prod" }),
      matches: true,
    },
    {
      name: "a flag without a value",
      match: "{ flags.force: true }",
      call: kubectl(["delete", "pod", "x"], { force: true }),
      matches: true,
    },
    {
      name: "raw argv for any CLI",
      match: "{ argv: { any_of: [--force] } }",
      call: kubectl(["delete", "pod", "x", "--force"], { force: true }),
      matches: true,
    },
    {
      name: "path matches the template when one matched",
      match: '{ method: PUT, path: "/repos/{o}/{r}/pulls/{n}/merge" }',
      call: http({
        method: "PUT",
        path: "/repos/acme/web/pulls/7/merge",
        pathTemplate: "/repos/{o}/{r}/pulls/{n}/merge",
      }),
      matches: true,
    },
    {
      name: "path is the literal path when no template matched",
      match: "{ path: /v1/charges }",
      call: http({ path: "/v1/charges" }),
      matches: true,
    },
    {
      name: "a query parameter",
      match: "{ query.state: open }",
      call: http({ query: { state: "open" } }),
      matches: true,
    },
    {
      name: "a repeated query parameter is a list",
      match: "{ query.label: { any_of: [urgent] } }",
      call: http({ query: { label: ["bug", "urgent"] } }),
      matches: true,
    },
    {
      name: "a body path",
      match: "{ method: POST, body.amount: { max: 5000 } }",
      call: http({ method: "POST", path: "/v1/refunds", body: { amount: 2500 } }),
      matches: true,
    },
  ]);
});

describe("rule values are normalized like the call's", () => {
  it("matches repo in any case and method in any case", () => {
    expect(allowedBy("{ repo: Acme/Web }", facts({ repo: "acme/web" }))).toBe(true);
    expect(
      allowedBy("{ repo: { one_of: [Acme/API, ACME/Web] } }", facts({ repo: "acme/web" })),
    ).toBe(true);
    expect(allowedBy("{ repo: Acme/Web }", facts({ repo: "acme/api" }))).toBe(false);
    const get = facts({ http: { method: "GET", path: "/", query: {} } });
    expect(allowedBy("{ method: get }", get)).toBe(true);
    expect(allowedBy("{ method: { one_of: [get, head] } }", get)).toBe(true);
    expect(allowedBy("{ method: post }", get)).toBe(false);
    // Query and flag values are text on the call; a number in the rule means its text.
    const limited = facts({ http: { method: "GET", path: "/", query: { limit: "100" } } });
    expect(allowedBy("{ query.limit: 100 }", limited)).toBe(true);
    expect(allowedBy("{ query.limit: { one_of: [50, 100] } }", limited)).toBe(true);
    expect(allowedBy("{ query.limit: 50 }", limited)).toBe(false);
    // matches too, in either case, without changing what the pattern means.
    expect(allowedBy("{ method: { matches: 'get|head' } }", get)).toBe(true);
    expect(allowedBy("{ repo: { matches: 'Acme/.*' } }", facts({ repo: "acme/web" }))).toBe(true);
    expect(allowedBy("{ repo: { matches: 'acme/\\D+' } }", facts({ repo: "acme/web" }))).toBe(true);
    expect(allowedBy("{ repo: { matches: 'Acme/API' } }", facts({ repo: "acme/web" }))).toBe(false);
    // The same for every field heel stores in one case.
    expect(allowedBy("{ team: { matches: 'eng|ops' } }", facts({ fields: { team: "ENG" } }))).toBe(
      true,
    );
    expect(
      allowedBy("{ currency: { matches: 'USD|EUR' } }", facts({ fields: { currency: "usd" } })),
    ).toBe(true);
    expect(
      allowedBy("{ recipients: { matches: '.*@Vendor\\.com' } }", rcpt("bob@vendor.com")),
    ).toBe(true);
    expect(allowedBy("{ team: { matches: 'OPS' } }", facts({ fields: { team: "ENG" } }))).toBe(
      false,
    );
    // Fields heel passes through as they are keep their case.
    expect(allowedBy("{ tool: { matches: 'Send_.*' } }", facts({ tool: "send_email" }))).toBe(
      false,
    );
  });
});
