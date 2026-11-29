# No ternaries

Followed by [0006](0006-no-ternaries-anywhere-and-how-optional-keys-are-written.md).

2026-11-28, Avi: "there are ways to not use ternaries at all."

A ternary packs a branch into an expression, and nested or chained ones make a reader hold several paths at once. heel uses none. Biome's `noTernary` enforces it. When it came in, `src/` had 1,678 ternaries, so the rule starts off for each area and each area's conversion PR turns it on there.

Write instead:

- A small named function with `if` and early returns, when a value depends on a condition.
- A lookup object or `Record` when the choice is between known keys (`STATUS_LABEL[status]`).
- `` ${cond && html`...`} `` in a Hono template, but only when `cond` is a boolean: `html` renders `false`, `""`, `null` and `undefined` as nothing, and `0` as "0".
- `??` for a default when the value is `null` or `undefined`.

Not allowed as replacements: `let` reassigned in an `if` to fake a ternary, and `a && b || c`, which picks `c` when `b` is falsy.
