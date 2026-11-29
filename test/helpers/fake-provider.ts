import type { Call } from "../../src/core/call.ts";
import { itemsFromIds, SINGLE_ITEM } from "../../src/core/items.ts";
import type { StateCheck } from "../../src/core/rules/compile.ts";
import {
  type Definition,
  type NormalizeContext,
  type Normalized,
  UpstreamError,
} from "../../src/gateway/pipeline/ports.ts";

/** The fake provider definition the pipeline harness runs calls against. */

/**
 * What the fake upstream does when a call runs:
 * - `ok`: answers with `{ ran: tool }`;
 * - `error`: answers with an error response;
 * - `drop`: the connection drops after the request went out;
 * - `hang`: never answers, ignoring the abort signal, so only heel's own
 *   deadline can end the wait;
 * - `custom`: a real exchange, e.g. over a socket to a local server.
 */
export type UpstreamBehavior =
  | { kind: "ok" }
  | { kind: "error"; status: number; body: unknown }
  | { kind: "drop" }
  | { kind: "hang" }
  | { kind: "custom"; run: (call: Call, signal: AbortSignal) => Promise<unknown> };

/** What the fake's state lookup does for a check. */
export type LookupBehavior = "pass" | "fail" | "throw" | "hang" | "garbage";

export type NormalizeHook = (base: Call, ctx: NormalizeContext) => Promise<Normalized>;
export type HideHook = NonNullable<Definition["hide"]>;

function never<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

function stringList(value: unknown): string[] | undefined {
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value;
  return undefined;
}

/** The call's arguments as a fresh object; anything but an object counts as none. */
function argsObject(args: unknown): Record<string, unknown> {
  if (typeof args === "object" && args !== null && !Array.isArray(args)) return { ...args };
  return {};
}

/**
 * The fake definition's normalization: it reads what a real definition
 * would derive straight from the arguments. `action`, `recipients`, `repo`
 * and `persistence` become the call's fields; `ids` is a batch whose length
 * is its items (Gmail `batchDelete`), and an `ids` that isn't a list can't
 * be expanded.
 */
export function fakeNormalize(base: Call): Normalized {
  const args = argsObject(base.args);
  let items = SINGLE_ITEM;
  if (Object.hasOwn(args, "ids")) {
    const expanded = itemsFromIds(args["ids"]);
    if (!expanded.ok) return { ok: false, reason: "batch_unexpandable" };
    items = expanded.items;
  }
  const action = args["action"];
  const recipients = stringList(args["recipients"]);
  const repo = args["repo"];
  const persistence = args["persistence"];
  return {
    ok: true,
    call: {
      ...base,
      ...(typeof action === "string" && { action, kind: "write" as const }),
      ...(recipients !== undefined && { recipients }),
      ...(typeof repo === "string" && { repo }),
      ...(typeof persistence === "boolean" && { persistence }),
      items,
    },
  };
}

export class FakeProvider {
  /** Each call the pipeline asked the definition to normalize, as it arrived. */
  readonly normalized: Call[] = [];
  /** Each call that reached the upstream. */
  readonly executed: Call[] = [];
  /** Each state lookup, in order. */
  readonly lookups: StateCheck[] = [];
  upstream: UpstreamBehavior = { kind: "ok" };
  readonly states = new Map<StateCheck, LookupBehavior>();
  /** Replaces `fakeNormalize`, e.g. to rewrite arguments or fail a read. */
  normalizeHook: NormalizeHook | null = null;
  /** Runs as the call goes upstream, before the upstream answers. */
  onExecute: ((call: Call) => void) | null = null;
  hide: HideHook | null = null;
  /** False for a provider with no state checks (the definition omits `stateCheck`). */
  hasStateChecks = true;

  /** The definition as the pipeline sees it, built from the current settings. */
  definition(): Definition {
    const definition: Definition = {
      normalize: (base, ctx) => {
        this.normalized.push(base);
        return this.normalizeHook?.(base, ctx) ?? Promise.resolve(fakeNormalize(base));
      },
      execute: (call, signal) => this.#execute(call, signal),
    };
    if (this.hasStateChecks) definition.stateCheck = (check) => this.#lookup(check);
    if (this.hide !== null) definition.hide = this.hide;
    return definition;
  }

  async #execute(call: Call, signal: AbortSignal): Promise<unknown> {
    this.executed.push(call);
    this.onExecute?.(call);
    const behavior = this.upstream;
    switch (behavior.kind) {
      case "ok":
        return { ran: call.tool };
      case "error":
        throw new UpstreamError(behavior.status, behavior.body);
      case "drop":
        throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
      case "hang":
        return never();
      case "custom":
        return behavior.run(call, signal);
    }
  }

  async #lookup(check: StateCheck): Promise<"pass" | "fail"> {
    this.lookups.push(check);
    const behavior = this.states.get(check) ?? "pass";
    switch (behavior) {
      case "pass":
      case "fail":
        return behavior;
      case "throw":
        throw new Error("GitHub answered 502");
      case "hang":
        return never();
      case "garbage":
        // A definition bug the type system can't see once the value crossed a JSON boundary.
        return JSON.parse('"maybe"') as "pass";
    }
  }
}
