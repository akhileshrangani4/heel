# A result is `{ ok: true, ...fields }` or `{ ok: false, code, message }`

2026-11-28, Avi, accepted after reviewing #316, the `src/core` pilot for [0003](0003-errors-are-values-and-catch-only-at-boundaries.md). The other areas convert to this shape next.

Checked by `pnpm results:drift`.

0003 left one question open: what a returned failure looks like. When the pilot started, a script that reads each `{ ok: false, ... }` in `src/` found 253 objects and types (0003's 273 counted matching lines). The failure sat in `message` (101), `reason` (92), `problem` (29), `why` (5), `failure` (5) or `error` (4), and 17 of the `reason` ones add a `detail`. Where the value is written out, `reason`, `why` and `failure` hold a snake_case code (71 of 71) and `message` and `problem` hold a sentence for a person (58 of 58). One `reason` holds an error's message (`src/serve/open-vault.ts`). heel already had both halves under several names, so this record picks one name for each.

```ts
// src/util/result.ts
export interface Failure<Code extends string> {
  ok: false;
  code: Code; // stable and snake_case: what a caller branches on
  message: string; // for a person, shown as written
}
```

- The failure side always has both `code` and `message`. It may carry more named fields when a caller needs them, such as an issue list or a pause scope.
- The success side keeps its own named fields: `{ ok: true, owner }`, `{ ok: true, model }`. There is no generic `Result<T>` with a `value`.
- `Failure` is the only shared piece. A literal `{ ok: false, code: "unknown_user", message }` reads as what it is, and the declared return type checks it.

Before, from `src/core/lookslike/model.ts` and its loader:

```ts
export function parseLooksLikeModel(input: unknown): LooksLikeModel {
  const file = ModelFileSchema.parse(input); // throws on a stale or broken file
  // ...decodes each head, throwing when its weights are the wrong length
}

// src/lookslike/load.ts
try {
  return { status: "loaded", model: parseLooksLikeModel(JSON.parse(raw)) };
} catch (error) {
  return { status: "unavailable", path, error: describe(error) };
}
```

After:

```ts
export function parseLooksLikeModel(
  input: unknown,
): { ok: true; model: LooksLikeModel } | Failure<"invalid_model"> {
  const parsed = ModelFileSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, code: "invalid_model", message: `looks_like model: ${z.prettifyError(parsed.error)}` };
  }
  // ...decodes each head, returning the same failure when its weights are the wrong length
}

// src/lookslike/load.ts
const parsed = parseLooksLikeModel(json);
if (!parsed.ok) return { status: "unavailable", path, error: parsed.message };
return { status: "loaded", model: parsed.model };
```

The one `catch` left in the loader wraps the file read and `JSON.parse`, the kind of boundary 0003 keeps.

`code`, not `reason`: `reason` is the most common name for the code today, but heel also uses `reason` for why a call was denied (`DenyReason`, the audit log). That is data about a call, not a function's failure, and `code` keeps the two apart.

How it is checked: TypeScript checks each converted function against `Failure`. Once every area has converted, a drift check will refuse an `ok: false` without `code` and `message`.

Turned down:

- A result library (neverthrow, Effect): a new dependency and vocabulary for what a discriminated union already does.
- A generic `Result<T, E>` with `value` and `error`: callers would read `result.value.model` instead of `result.model`.
- A `fail(code, message)` helper: it saves a line and hides the object a reader would otherwise see.
