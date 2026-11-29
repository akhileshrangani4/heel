import { describe, expect, it } from "vitest";
import { args, oneRule, rcpt, ruleSet, run, table } from "./helpers.ts";

describe("any_domain_in and all_domain_in", () => {
  table([
    {
      name: "any: one address in the set is enough",
      match: "{ recipients: { any_domain_in: [clientco.com, partner.io] } }",
      call: rcpt("me@company.com", "ceo@clientco.com"),
      matches: true,
    },
    {
      name: "any: no address in the set",
      match: "{ recipients: { any_domain_in: [clientco.com] } }",
      call: rcpt("me@company.com"),
      matches: false,
    },
    {
      name: "any: empty list is false",
      match: "{ recipients: { any_domain_in: [clientco.com] } }",
      call: rcpt(),
      matches: false,
    },
    {
      name: "all: every address in the set",
      match: "{ recipients: { all_domain_in: [company.com] } }",
      call: rcpt("a@company.com", "b@company.com"),
      matches: true,
    },
    {
      name: "all: one address outside fails",
      match: "{ recipients: { all_domain_in: [company.com] } }",
      call: rcpt("a@company.com", "b@clientco.com"),
      matches: false,
    },
    {
      name: "all: empty list is false, so unresolved recipients never pass vacuously",
      match: "{ recipients: { all_domain_in: [company.com] } }",
      call: rcpt(),
      matches: false,
    },
    {
      name: "a domain matches only itself, not its subdomains",
      match: "{ recipients: { any_domain_in: [clientco.com] } }",
      call: rcpt("a@mail.clientco.com"),
      matches: false,
    },
    {
      name: "*.domain matches subdomains",
      match: '{ recipients: { all_domain_in: ["*.clientco.com"] } }',
      call: rcpt("a@mail.clientco.com", "b@eu.mail.clientco.com"),
      matches: true,
    },
    {
      name: "*.domain doesn't match the bare domain",
      match: '{ recipients: { any_domain_in: ["*.clientco.com"] } }',
      call: rcpt("a@clientco.com"),
      matches: false,
    },
    {
      name: "domains compare case-insensitively",
      match: "{ recipients: { any_domain_in: [ClientCo.com] } }",
      call: rcpt("CEO@CLIENTCO.COM"),
      matches: true,
    },
    {
      name: "IDNA: a Unicode domain in the rule matches its punycode form",
      match: "{ recipients: { any_domain_in: [bücher.example] } }",
      call: rcpt("a@xn--bcher-kva.example"),
      matches: true,
    },
    {
      name: "IDNA: a Unicode address matches a punycode rule",
      match: "{ recipients: { any_domain_in: [xn--bcher-kva.example] } }",
      call: rcpt("a@bücher.example"),
      matches: true,
    },
    {
      name: "on an args value: a header-style list is read in full",
      match: "{ args.to: { all_domain_in: [company.com] } }",
      call: args({ to: 'a@company.com, "Doe, J" <j@company.com>' }),
      matches: true,
    },
    {
      name: "on an args list: an element whose path ran out has no domain",
      match: "{ args.to.address: { all_domain_in: [company.com] } }",
      call: args({ to: [{ address: "a@company.com" }, { name: "J" }] }),
      matches: false,
    },
  ]);
});

describe("address normalization", () => {
  table([
    {
      name: "only the addr-spec is kept",
      match: "{ recipients: { one_of: [bob@vendor.com] } }",
      call: rcpt("Bob Smith <Bob@Vendor.com>"),
      matches: true,
    },
    {
      name: "a +tag stays as written",
      match: "{ recipients: { one_of: [user@x.com] } }",
      call: rcpt("user+tag@x.com"),
      matches: false,
    },
    {
      name: "a +tag in the rule matches the same tag",
      match: "{ recipients: { one_of: [user+tag@x.com] } }",
      call: rcpt("User+Tag@x.com"),
      matches: true,
    },
  ]);

  it("denies the call when a recipient doesn't parse, even under a catch-all allow", () => {
    const evaluation = run(
      ruleSet({ owner: oneRule("{}") }),
      rcpt("ceo@clientco.com", "not an address"),
    );
    expect(evaluation.verdict).toMatchObject({ decision: "deny", reason: "address_unparseable" });
  });

  it("denies the call when an address check meets a value that isn't an address", () => {
    const evaluation = run(
      ruleSet({ owner: oneRule("{ args.to: { any_domain_in: [company.com] } }") }),
      args({ to: "nobody" }),
    );
    expect(evaluation.verdict).toMatchObject({ decision: "deny", reason: "address_unparseable" });
  });
});
