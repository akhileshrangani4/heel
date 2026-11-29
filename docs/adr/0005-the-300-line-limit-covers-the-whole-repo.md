# The 300-line limit covers the whole repo

Followed by [0006](0006-no-ternaries-anywhere-and-how-optional-keys-are-written.md).

2026-11-28, Avi: "it should be extended onto the whole codebase." Widens the scope of 0001.

0001 put the 300-line limit on `src/`. Tests, e2e suites, scripts and the docs site are read just as often, so the limit now covers every hand-written file Biome checks: `test/`, `e2e/`, `scripts/`, `bin/` and `docs/site/`. Before it came in, 54 files outside `src/` were longer; #293 to #296 split them by what they cover, with every test's title and body unchanged and the test count the same.

Exempt, because they are data that is regenerated rather than read:

- `src/definitions/cli/generated/` (`pnpm gen:cli-tables`)
- `scripts/lib/lookslike/synthetic/families.ts` (the looks_like training set)

`docs/site` is a separate Next.js app that Biome did not check before. It now gets this one rule and no others, with Biome's formatter off there, so its own conventions stay as they are.
