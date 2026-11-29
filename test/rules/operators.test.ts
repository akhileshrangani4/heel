import { describe } from "vitest";
import { args, facts, rcpt, table } from "./helpers.ts";

describe("equals", () => {
  table([
    { name: "scalar shorthand", match: "{ account: gmail-work }", call: facts(), matches: true },
    {
      name: "explicit equals",
      match: "{ account: { equals: gmail-work } }",
      call: facts(),
      matches: true,
    },
    {
      name: "case-sensitive on text",
      match: "{ account: Gmail-Work }",
      call: facts(),
      matches: false,
    },
    {
      name: "addresses compare lower-cased",
      match: "{ recipients: { equals: [Bob@Vendor.com] } }",
      call: rcpt("bob@VENDOR.COM"),
      matches: true,
    },
    {
      name: "on a list: the set equals the given set, in any order",
      match: "{ recipients: { equals: [a@x.com, b@y.com] } }",
      call: rcpt("b@y.com", "a@x.com"),
      matches: true,
    },
    {
      name: "on a list: a subset is not equal",
      match: "{ recipients: { equals: [a@x.com, b@y.com] } }",
      call: rcpt("a@x.com"),
      matches: false,
    },
    {
      name: "on a list: a scalar equals a one-element list",
      match: "{ recipients: a@x.com }",
      call: rcpt("a@x.com"),
      matches: true,
    },
    {
      name: "on a list: a scalar never equals a longer list",
      match: "{ recipients: a@x.com }",
      call: rcpt("a@x.com", "b@y.com"),
      matches: false,
    },
    {
      name: "empty list: matches equals []",
      match: "{ argv: { equals: [] } }",
      call: facts({ cli: { command: "true", flags: {}, argv: [] } }),
      matches: true,
    },
    {
      name: "empty list: a scalar doesn't equal it",
      match: "{ recipients: a@x.com }",
      call: rcpt(),
      matches: false,
    },
  ]);
});

describe("one_of", () => {
  table([
    {
      name: "single value in the set",
      match: "{ repo: { one_of: [acme/web, acme/api] } }",
      call: facts({ repo: "acme/web" }),
      matches: true,
    },
    {
      name: "single value not in the set",
      match: "{ repo: { one_of: [acme/web, acme/api] } }",
      call: facts({ repo: "acme/docs" }),
      matches: false,
    },
    {
      name: "list: every element in the set",
      match: "{ recipients: { one_of: [a@x.com, b@x.com] } }",
      call: rcpt("a@x.com", "b@x.com"),
      matches: true,
    },
    {
      name: "list: one element outside the set fails",
      match: "{ recipients: { one_of: [a@x.com, b@x.com] } }",
      call: rcpt("a@x.com", "c@x.com"),
      matches: false,
    },
    {
      name: "empty list is false",
      match: "{ recipients: { one_of: [a@x.com] } }",
      call: rcpt(),
      matches: false,
    },
  ]);
});

describe("any_of", () => {
  table([
    {
      name: "single value: same as one_of",
      match: "{ repo: { any_of: [acme/web] } }",
      call: facts({ repo: "acme/web" }),
      matches: true,
    },
    {
      name: "single value outside the set",
      match: "{ repo: { any_of: [acme/web] } }",
      call: facts({ repo: "acme/api" }),
      matches: false,
    },
    {
      name: "list: at least one element in the set",
      match: "{ recipients: { any_of: [a@x.com] } }",
      call: rcpt("c@x.com", "a@x.com"),
      matches: true,
    },
    {
      name: "list: no element in the set",
      match: "{ recipients: { any_of: [a@x.com] } }",
      call: rcpt("c@x.com"),
      matches: false,
    },
    {
      name: "empty list is false",
      match: "{ recipients: { any_of: [a@x.com] } }",
      call: rcpt(),
      matches: false,
    },
  ]);
});

describe("matches", () => {
  table([
    {
      name: "the whole value matches",
      match: '{ tool: { matches: "send_.*" } }',
      call: facts({ tool: "send_message" }),
      matches: true,
    },
    {
      name: "anchored: a match inside the value isn't enough",
      match: '{ tool: { matches: "send_.*" } }',
      call: facts({ tool: "resend_message" }),
      matches: false,
    },
    {
      name: "case-sensitive unless (?i)",
      match: '{ tool: { matches: "SEND_.*" } }',
      call: facts({ tool: "send_message" }),
      matches: false,
    },
    {
      name: "(?i) folds case",
      match: '{ tool: { matches: "(?i)SEND_.*" } }',
      call: facts({ tool: "send_message" }),
      matches: true,
    },
    {
      name: "list: every element matches",
      match: '{ args.labels: { matches: "[A-Z]+" } }',
      call: args({ labels: ["INBOX", "SPAM"] }),
      matches: true,
    },
    {
      name: "list: one element that doesn't match fails",
      match: '{ args.labels: { matches: "[A-Z]+" } }',
      call: args({ labels: ["INBOX", "work"] }),
      matches: false,
    },
    {
      name: "empty list is false",
      match: '{ args.labels: { matches: ".*" } }',
      call: args({ labels: [] }),
      matches: false,
    },
    {
      name: "a non-string value never matches",
      match: '{ args.amount: { matches: ".*" } }',
      call: args({ amount: 5 }),
      matches: false,
    },
  ]);
});

describe("max", () => {
  table([
    {
      name: "list: length at the limit",
      match: "{ recipients: { max: 2 } }",
      call: rcpt("a@x.com", "b@x.com"),
      matches: true,
    },
    {
      name: "list: length over the limit",
      match: "{ recipients: { max: 2 } }",
      call: rcpt("a@x.com", "b@x.com", "c@x.com"),
      matches: false,
    },
    {
      name: "empty list is true",
      match: "{ recipients: { max: 2 } }",
      call: rcpt(),
      matches: true,
    },
    {
      name: "number at the limit",
      match: "{ args.amount: { max: 100 } }",
      call: args({ amount: 100 }),
      matches: true,
    },
    {
      name: "number over the limit",
      match: "{ args.amount: { max: 100 } }",
      call: args({ amount: 100.5 }),
      matches: false,
    },
    {
      name: "a numeric string is not a number",
      match: "{ args.amount: { max: 100 } }",
      call: args({ amount: "5" }),
      matches: false,
    },
  ]);
});
