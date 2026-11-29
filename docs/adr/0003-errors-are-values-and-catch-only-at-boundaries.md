# Errors are values, and `catch` lives only at boundaries

Accepted 2026-11-28, with the shape settled by [0007](0007-the-result-shape.md).

2026-11-28, Avi: "I don't want to use a lot of try catch." Proposed: the exact shape is settled by a pilot on `src/core` before other areas convert.

A function that can fail in an expected way (not found, invalid input, denied, an upstream refusal) returns that failure as a value, so the caller sees it in the type and has to handle it. heel already does this in 273 places with `{ ok: false, ... }`, but the failure field has six names (`message`, `reason`, `problem`, `why`, `failure`, `error`). The pilot settles one shape for the failure side: a stable `code` callers branch on and a `message` for people.

`catch` stays only where a boundary turns a thrown error into an answer:

- the CLI's mapping from an error to an exit code,
- the HTTP error handler,
- one helper that wraps a third-party call that throws (`JSON.parse`, a library) and returns a value.

What stays as it is, because changing it would weaken fail-closed:

- `throw` is not banned. A bug, or a state that should never happen, still throws, and the boundaries above turn it into a denial.
- Inside `db.transaction`, failures keep throwing: better-sqlite3 rolls back only when the callback throws, so a returned failure would commit half a change.
- A guard that returns nothing and throws on failure stays that way, unless the converted version returns the value the next step needs. A returned failure that a caller can ignore fails open.
- `try { } finally { }` for cleanup is not error handling and is allowed.
