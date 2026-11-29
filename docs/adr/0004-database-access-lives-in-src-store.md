# Database access lives in src/store

2026-11-28, Avi: "we can also have a separate package for db transaction so we dont have to use raw sql inline."

A route or a gateway step should say what it needs (`decideApproval(db, id, verdict)`), not how the rows are read and written. So every query, insert, update and transaction lives in `src/store`, behind a function named for what it does. The rest of heel passes the `HeelDb` handle and calls those functions. It never imports `drizzle-orm`, `better-sqlite3` or `src/store/schema/`.

When this came in, 59 files outside `src/store` built queries themselves, and 26 of heel's 35 transactions were in them, mostly in web routes. Raw SQL strings were already almost all in `src/store` (28 there, 1 outside), so the change is about where query code lives, not about removing SQL.

How it is checked: a `noRestrictedImports` override in `biome.json` forbids those imports in `src/` outside `src/store` and `src/core` (core already forbids all I/O). The 59 files are listed as exceptions in that override. The list only shrinks: a PR that moves a file's queries into `src/store` removes its line, and a new file can't be added to it.

This also settles where transactions throw (ADR 0003). better-sqlite3 rolls back only when the callback throws, so a store function may throw inside its own transaction, and the store function turns that into a returned failure for its caller. Callers never see a transaction.

Turned down:

- A separate npm workspace package: `src/store` with an enforced boundary gives the same separation without a second package to build and version. If heel's store is ever published on its own (roadmap 4.10, heel as a JavaScript package), this boundary is what makes that a move rather than a rewrite.
- Hiding SQL behind a generic repository class per table: it adds a layer that only forwards. Store functions are named by what the caller wants done, and one function may touch several tables in one transaction.
