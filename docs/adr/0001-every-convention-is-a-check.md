# Every convention is a check, and a file in src has at most 300 lines

Scope widened by [0005](0005-the-300-line-limit-covers-the-whole-repo.md).

2026-11-28, Avi. Landed in #279; files split in #280 to #287.

heel's code should be understandable when a person looks at it. A rule written only in prose drifts, so where a convention can be checked by a machine, it is a check that fails CI, and the prose docs keep only the judgement calls. The idea comes from mattpocock/cookout, whose coding standards are 32 lines because everything else is lint.

The first checks, all in Biome:

- A file in `src/` has at most 300 lines as Biome counts them (`noExcessiveLinesPerFile`). A reader can hold a file that size in their head. The 57 files that were longer when the rule came in were listed in `biome.long-files.json`, capped at their size, and split by area until the list is empty. `pnpm gen:long-files` only ever lowers a cap, and `pnpm long-files:drift` fails a raised one.
- No import cycles (`noImportCycles`).
- `process.env` is read only in `src/serve.ts` and `src/cli/tui.ts` (`noProcessEnv`).

Turned down:

- dependency-cruiser for import rules, as cookout uses: it does not support TypeScript 7. Biome already had every rule needed, so heel gained no tool.
- Capping only, without splitting: a cap stops growth but leaves 1,000-line files. Avi: "we need to shrink those files too."
