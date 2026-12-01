import type { Tool } from "@modelcontextprotocol/server";

/**
 * heel's own tools as an agent sees them in tools/list: name, description
 * and schemas. Pure. heel answers them itself, so an account tool by one of
 * these names is never listed.
 */

export const HEEL_STATUS = "heel_status";

export const HEEL_STATUS_TOOL: Tool = {
  name: HEEL_STATUS,
  description:
    "Where an approval request stands (approval_id: pending, approved, denied, expired or executed), " +
    "or where a background script stands (script_id: running, parked waiting for approval, completed, " +
    "error, paused or stopped, with what it printed and returned once it ends). " +
    "Read-only: it never runs anything. You rarely need it: a call that needs approval waits for the decision " +
    "and answers with the result. Only if it answered `pending` (no one decided in time), send the identical call " +
    "again once this says approved; a background script carries on by itself.",
  inputSchema: {
    type: "object",
    properties: {
      approval_id: { type: "string", description: "The approvalId a pending result gave." },
      script_id: {
        type: "string",
        description: "The script id run_code gave a background script.",
      },
    },
    additionalProperties: false,
  },
};

export const HEEL_HISTORY = "heel_history";

/**
 * What the calling agent's owner decided about its requests,
 * so it can propose rules from the pattern. heel's own, like `heel_status`.
 */
export const HEEL_HISTORY_TOOL: Tool = {
  name: HEEL_HISTORY,
  description:
    "What your owner decided about your requests that asked for approval, in the last 30 days: " +
    "grouped by account, action and what a rule can match (repo, calendar, recipients' domains), " +
    "with how many were approved and denied and on how many days. Only your own requests; never their contents. " +
    "Also lists rules heel would suggest for you from them (what it would allow or deny, from your own calls), each with an id. To ask for one, call " +
    'heel_propose_rules with {"suggestion": "<id>"}; nothing changes until your owner adds it with a passkey. ' +
    "Use it when the same kind of call keeps asking, before proposing a rule.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  outputSchema: {
    type: "object",
    properties: {
      window_days: { type: "number" },
      decisions: { type: "array", items: { type: "object" } },
      suggestions: { type: "array", items: { type: "object" } },
      message: { type: "string" },
    },
  },
};

export const HEEL_PROPOSE_RULES = "heel_propose_rules";

/**
 * Proposing rules for the agent's owner. heel's own, like
 * `heel_status`: an account tool by this name is never listed.
 */
export const HEEL_PROPOSE_RULES_TOOL: Tool = {
  name: HEEL_PROPOSE_RULES,
  description:
    "Propose rules for your owner's heel rules file, for when a call you need is denied or asks every time, or in setup before you ask for connections (name an account by the alias you'll request); " +
    "hide entries, for email your owner wants kept from agents (yourself included); " +
    "and workdirs, the directories your own heel run may work in. " +
    "Nothing changes until your owner reads them on heel's approval page and adds them with a passkey. " +
    "When they name an account you request, that request's page shows them too and one passkey approves both (the answers' approveAt points there). " +
    "Rules go first in the file, so they decide the calls they match. Each rule, hide entry and workdir needs a short why, in one plain sentence. " +
    "A newer proposal replaces your earlier one that is still waiting, so send every rule in one call. Rules reference: https://useheel.dev/docs/rules-reference",
  inputSchema: {
    type: "object",
    properties: {
      rules: {
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          properties: {
            rule: {
              type: "object",
              description:
                "One rule as a heel rules file writes it: name (optional), match, then (allow, ask or deny). " +
                'For example {"name": "read-repos", "match": {"action": "github.read"}, "then": "allow"}.',
            },
            why: {
              type: "string",
              description: "One plain sentence your owner reads: why you need this rule.",
            },
          },
          required: ["rule", "why"],
          additionalProperties: false,
        },
      },
      hide: {
        type: "array",
        maxItems: 20,
        description:
          "Optional. Email to hide from agents. Hidden messages drop out of searches and lists, " +
          "and fetching, replying to or deleting one is denied. A hide entry only hides more.",
        items: {
          type: "object",
          properties: {
            entry: {
              type: "object",
              description:
                "One hide entry as a heel rules file writes it, for email: from, to, subject, labels or looks_like. " +
                'For example {"email": {"looks_like": ["password_reset", "login_code"]}}.',
            },
            why: {
              type: "string",
              description: "One plain sentence your owner reads: why this should be hidden.",
            },
          },
          required: ["entry", "why"],
          additionalProperties: false,
        },
      },
      workdirs: {
        type: "array",
        maxItems: 10,
        description:
          "Optional. Directories on heel's host where your heel run commands may start and change files, " +
          "added to the ones you have. For when heel run says a directory isn't one of your workdirs.",
        items: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "An absolute path, such as /home/me/project.",
            },
            why: {
              type: "string",
              description: "One plain sentence your owner reads: why you need to work there.",
            },
          },
          required: ["path", "why"],
          additionalProperties: false,
        },
      },
      reason: {
        type: "string",
        description: "Optional. What you're working on that needs these changes.",
      },
      suggestion: {
        type: "string",
        description:
          "Instead of rules: the id of a rule heel_history suggests for you. heel writes that rule itself " +
          "and puts it where it belongs in your owner's file; send nothing else with it.",
      },
    },
    required: [],
    additionalProperties: false,
  },
};

export const HEEL_REQUEST_CONNECTION = "heel_request_connection";

/**
 * Asking the agent's owner to connect an account. heel's own:
 * an account tool by this name is never listed.
 */
export const HEEL_REQUEST_CONNECTION_TOOL: Tool = {
  name: HEEL_REQUEST_CONNECTION,
  description:
    "Ask your owner to connect an account you need: Gmail, Google Calendar, Outlook, GitHub, Slack, Linear, Notion, Stripe, or a remote MCP server by its https URL. " +
    "Your owner reads the request on heel's approval page and approves it with a passkey, then signs in there or pastes the service's key there; you never see a password, token or key. " +
    "Nothing is connected, and the URL isn't contacted, until they do. Once it's connected, your owner's rules decide what you can do with it. " +
    "For a key, the answer's keyHelp says where to make it, which permissions to give it and the command that hands it to heel: pass that to your owner, and never ask for the key. " +
    "Give it a short alias (how rules and tools will name it, like gmail-work) and a why. " +
    "Asking again for the same alias replaces your earlier request; at most 5 can wait at once.",
  inputSchema: {
    type: "object",
    properties: {
      service: {
        type: "string",
        enum: [
          "gmail",
          "google-calendar",
          "outlook",
          "github",
          "slack",
          "linear",
          "notion",
          "stripe",
          "mcp",
        ],
        description:
          "What to connect. Gmail, Google Calendar and Outlook: your owner signs in. GitHub, Slack, Linear, Notion and Stripe: your owner pastes a key on heel's page. mcp is a remote MCP server; give its url.",
      },
      alias: {
        type: "string",
        description:
          "What to call the account: a letter, then lower-case letters, digits or '-'. For example gmail-work.",
      },
      url: { type: "string", description: "For mcp only: the server's https URL." },
      oauth: {
        type: "boolean",
        description: "For mcp only: whether the server wants OAuth sign-in. Defaults to true.",
      },
      why: {
        type: "string",
        description: "One plain sentence your owner reads: why you need this account.",
      },
    },
    required: ["service", "alias"],
    additionalProperties: false,
  },
};

export const RUN_CODE = "run_code";
export const HEEL_STUBS = "heel_stubs";

/** Code mode's one tool. */
export const RUN_CODE_TOOL: Tool = {
  name: RUN_CODE,
  description:
    "Run a Python script (Monty's subset) that calls your accounts as modules: `import gmail_work` then " +
    "`gmail_work.send(...)`. The script's last expression comes back as `output`, beside what it printed. " +
    "Reads of heel's built-in accounts have `_async` twins: `await asyncio.gather(...)` runs several at once. " +
    "Every call is checked by heel on its own. Each entry in `calls` says who decided it: `allow` (it ran " +
    "without asking; `rule` names the rule when it has a name), `approved` (your owner, `approvalId`), " +
    "`deny` (a rule or heel), `denied` (your owner). A denial raises PermissionError " +
    "at the call. If a call needs approval, the script waits there for the decision and carries on by itself. " +
    "Only if no one decides in time is the result `pending`, with the approval id and a `resume` id; once " +
    "heel_status says the approval is decided, call run_code with `resume` (no code) and the script carries " +
    "on from that call. If there's no `resume` id (`notParked` " +
    "says why), or you're paused, the script ended there; send the rest as a new script. A `busy` status means " +
    "heel already runs as many scripts as it allows at once, yours or all agents', so this one didn't " +
    "start; send it again once one has finished. See heel_stubs for " +
    "the functions and their arguments.",
  // heel_reason here covers every call the script makes: one sentence on what the script is for.
  inputSchema: {
    type: "object",
    properties: {
      code: { type: "string", description: "The script. Leave it out with `resume`." },
      background: {
        type: "boolean",
        description:
          "Run it in the background: the answer is a script id at once, and heel runs the script with up to " +
          "10 minutes of compute, carrying on by itself after any approval. Follow it with heel_status({ script_id }). " +
          "One at a time.",
      },
      resume: {
        type: "string",
        description:
          "A parked script's `resume` id, from a `pending` result, to carry on once its approval is decided.",
      },
      run_id: { type: "string", description: "Your run id, for per-run limits." },
      heel_reason: {
        type: "string",
        description:
          "Optional. One plain sentence on what this script is for. If a call in it needs approval, " +
          "heel shows it to the person deciding, next to what that call actually does. It never " +
          "changes whether a call runs.",
      },
    },
    additionalProperties: false,
  },
};

export const HEEL_STUBS_TOOL: Tool = {
  name: HEEL_STUBS,
  description: "The .pyi stubs of the modules run_code can import: one per account.",
  inputSchema: {
    type: "object",
    properties: { account: { type: "string", description: "Only this account's module." } },
    additionalProperties: false,
  },
};

export const HEEL_ACCOUNTS = "heel_accounts";

/**
 * What's behind heel for the agent: the accounts it can use,
 * and what it asked for that still waits for its owner. heel's own: an
 * account tool by this name is never listed.
 */
export const HEEL_ACCOUNTS_TOOL: Tool = {
  name: HEEL_ACCOUNTS,
  description:
    "What's behind heel for you: the accounts you can use (by alias and service), and your connection requests, rule proposals and rename still waiting for your owner. " +
    "Names and services only; heel never shows a key. Read-only. " +
    "An account's status is active, sign_in_needed (approved, but your owner hasn't signed in yet; signInAt says where, and signInFailed why a sign-in failed) or reconnect_required (its sign-in expired or was revoked, or its key is missing). " +
    "An account you asked for that your owner just connected with a key carries a `next` note until a call of yours on it runs: pass it on to your owner once a call on it works. " +
    "With wait: true and something still waiting (including the first sign-in to an account you asked for), it holds the call until that changes (your owner decides or signs in, a sign-in fails, a request expires, or an account connects) or for a few minutes at most, " +
    "so you don't need your owner to tell you they've approved. Its answer's wait.outcome says how the wait ended: " +
    '"changed", "nothing_changed" (no decision yet: call it again the same way to keep waiting) or "nothing_waiting".',
  inputSchema: {
    type: "object",
    properties: {
      wait: {
        type: "boolean",
        description:
          "Wait until something you asked for changes, then answer. Answers at once when nothing waits.",
      },
    },
    additionalProperties: false,
  },
};
