# Contributing to heel

How to work on heel itself: running it from a checkout, the checks CI runs, PR titles, and how releases are made. To use heel, see the [README](README.md) and [useheel.dev](https://useheel.dev).

## Run it from a checkout

Node 26.13 or later and pnpm. A checkout runs the TypeScript source directly, with no build step:

```sh
pnpm install
export HEEL_HOME=~/.heel-dev
node bin/heel.js vault init
node bin/heel.js serve
```

## Checks

CI runs these on PRs:

```sh
pnpm lint            # Biome, including the file-size limit and no import cycles
pnpm typecheck       # tsc
pnpm test            # unit and integration tests
pnpm test:e2e        # end-to-end, including the incident replays
pnpm test:invariants # every invariant in test/invariants.ts has a tagged test, and every tagged id is listed
pnpm db:drift        # migrations match the schema (after a schema change: pnpm db:generate)
pnpm schema:drift    # the rules JSON Schema matches the Zod schema
pnpm ui-css:drift    # the committed web UI stylesheet matches scripts/ui/tailwind.css
pnpm results:drift   # every `ok: false` in src/ has `code` and `message` (ADR 0007)
pnpm test:browser    # the approval page in a real browser
pnpm package:smoke   # the npm package installs and serves
```

`lint, typecheck, test` runs on every PR. The other jobs run on a PR only when it changes files they can break: CI's `what changed` job sorts the PR's files into groups (`dorny/paths-filter`, in `.github/workflows/ci.yml`), and each job waits on its group. A skipped job counts as passed. `test/ci/path-filters.test.ts` keeps the groups honest on every PR: it fails on a group path that matches no file (a rename or removal), on a new file no group covers (or add it to the test's list of files only `lint, typecheck, test` needs), and on a gated job whose suite, or a file the suite imports, falls outside its group. Every job also runs on each push to `main`. Dependencies, `.node-version`, TypeScript and test config, and the workflow itself start every job.

- **The sandbox suites:** `pnpm test:e2e` runs the real sandbox where the host has one. The `sandbox-*.test.ts` suites need Linux with bubblewrap; `e2e/runner/seatbelt.test.ts`, `e2e/runner/seatbelt-escape.test.ts` and `e2e/runner/seatbelt-case.test.ts` need macOS; CI's `macos-sandbox` job runs all of `e2e/runner` on `macos-15`, where the bubblewrap suites skip. Run them on a Mac when you change `src/runner/seatbelt-*.ts` (ADR 0011). On a Mac, start the suites with no `HEEL_*` secret in your environment (`HEEL_MASTER_KEY` and the like): the probe turns the sandbox off while one is set.
- **The Windows admin pipe:** on Windows the admin socket is a named pipe, and each side proves it holds heel's pipe key before a command goes over it (ADR 0015). CI's `admin-pipe-windows` job runs `test/admin/pipe-auth.test.ts` on real pipes on `windows-2025`; elsewhere the same tests run on a Unix socket.
- **heel install on Windows:** CI's `install-windows` job packs the checkout and runs `test/e2e/windows/install.ps1` on `windows-2025`, which runs elevated: it installs heel as a service with its own account, then checks the account, the data folder's ACL, heel on the PATH, admin commands from an elevated terminal, that a terminal-less standard user raises no elevation prompt, what a standard user can reach, a squatted pipe and a rerun. The UAC prompt itself can't be clicked in CI; `test/cli/escalate-windows.test.ts` covers the path to it. To try it on your own Windows machine, run the same script from a terminal opened with Run as administrator, on a machine you don't mind heel being installed on.
- **The docs site:** it's in [`docs/site`](docs/site/README.md) and builds from the README and `docs/*.md`.
- **The rules reference:** every example in [`docs/rules-reference.md`](docs/rules-reference.md) is run by `pnpm test`, and its built-in service tables come from the definitions. After changing a built-in tool, run `pnpm gen:rules-reference` (and update its entry in `scripts/lib/rules-reference-facts.ts` if the test asks).
- **The setup prompt:** the prompt an agent reads at useheel.dev/setup.md lives in `src/gateway/mcp/setup-prompt.ts`, and `docs/quickstart.md` prints it whole under "The prompt". Change the code, then paste it into the quickstart; `pnpm test` fails until they match.
- **The web UI:** pages are server-rendered HTML in `src/web/ui/`, styled with shadcn/ui's Tailwind classes (`src/web/ui/shadcn/`) and no React. After changing a class or `scripts/ui/tailwind.css`, run `pnpm gen:ui-css`. `pnpm ui:preview` serves every page and state with fixture data at desktop and phone sizes. The look follows one reference, the canvas in `taste/vercel/` (open `index.html` in a browser). The palette in `src/web/ui/theme.ts` comes from it, and `test/ui/taste-scale.test.ts` fails on a corner radius, rem font size, weight or drop shadow outside its scale (ADR 0017).
- **Decisions:** a choice about how heel is built goes in [`docs/adr/`](docs/adr/README.md) as a short dated record, in the PR that makes it. Never edit a landed record; write a new one that replaces it.
- **Database access:** queries and transactions live in `src/store`, behind functions named for what they do (ADR 0004). Elsewhere, pass the `HeelDb` handle and call those functions; Biome refuses `drizzle-orm`, `better-sqlite3` and `src/store/schema/` imports outside `src/store`. There are no exceptions: when a route needs new data, add a store function for it.
- **No ternaries** (ADR 0002): write `if` with early returns, a lookup table or `??` instead of `?:`. Biome refuses them everywhere except `docs/design/`, which is an archive. For a key that is present only sometimes, spread a boolean: `...(x !== undefined && { x })` (ADR 0006).
- **Errors are values** (ADRs 0003 and 0007): a function that can fail returns `{ ok: false, code, message }`. `pnpm results:drift` refuses one without both. The few `ok: false` shapes that aren't a function's failure, such as HTTP bodies and call denials, are listed with a reason at the top of `scripts/check-result-shape.ts`.
- **File size:** every hand-written file, tests, scripts and the docs site included, has at most 300 lines as Biome counts them, so a reader can hold it in their head (ADRs 0001 and 0005). Only generated CLI tables, the looks_like training set and the design reference in `taste/` are exempt. When a file grows past it, split it by meaning, never by line count. Biome also refuses import cycles, and `process.env` outside `src/serve.ts` and `src/cli/tui.ts`.
- **Screenshots:** after a UI change, run `pnpm docs:screenshots` to regenerate `docs/images/`, then `pnpm readme:phones` to draw the README phones in `assets/readme/` from them.

## PR titles

PRs are squash-merged, and the title becomes the commit that release-please reads to choose the next version. Use a conventional title: `feat: …`, `fix: …`, `docs: …`, `ci: …`, `chore: …`, `test: …` or `refactor: …`, with an optional scope (`feat(approvals): …`). The table under [Making a release](#making-a-release) shows which types release what.

## Releases

A release happens when you merge a release PR. Nothing is published before that.

### Making a release

1. **Merge PRs with conventional titles.** PRs are squash-merged, so the PR title becomes the commit that [release-please](https://github.com/googleapis/release-please) reads:

   | Title | Next version |
   | --- | --- |
   | `fix: …` | patch: 0.2.0 to 0.2.1 |
   | `feat: …` | patch before 1.0.0 (0.2.0 to 0.2.1); minor from 1.0.0 on |
   | `feat!: …`, or a `BREAKING CHANGE:` footer | minor before 1.0.0 (0.2.0 to 0.3.0); major from 1.0.0 on |
   | `docs:` | no release on its own; listed under **Documentation** in the next one |
   | `ci:`, `chore:`, `test:`, `refactor:` | no release on their own, and not in the changelog |

2. **The release PR updates itself.** After CI passes on `main`, release-please opens or updates a PR titled `chore(main): release <version>`. It bumps `version` in `package.json` and adds the release to `CHANGELOG.md`. The PR is opened from the repository owner's account, so CI runs on it.
3. **Merge the release PR.** That is the release. release-please tags `v<version>` and creates the GitHub release, then [`.github/workflows/release.yml`](.github/workflows/release.yml) publishes it (see below).

To release a version other than the one it proposes, put `Release-As: 1.0.0` in the body of a commit merged to `main`.

### What the release workflow does

| Job | Access | What it does |
| --- | --- | --- |
| `release-pr` | contents, PRs | release-please: opens or updates the release PR. After a release PR merges, it creates the tag and GitHub release. |
| `plan` | read | Publishes only a version that has a GitHub release, and only from the commit that tag points at. For npm and ghcr.io separately, checks whether that version is already published. |
| `build` | read only, no publish credentials | Installs, runs `pnpm package:smoke` (packs heel, installs the tarball with npm into an empty project, and checks that it starts, answers on both planes and accepts admin commands), packs the tarball and builds the image. |
| `npm` | npm publish only | Publishes the tarball `build` made, with provenance. Installs nothing. |
| `ghcr` | packages | Pushes the image `build` made, as `:<version>` and `:latest`. Installs nothing. |
| `docs` | read; the Vercel token | Deploys [useheel.dev](https://useheel.dev) from the released commit, once npm has the release ([`docs.yml`](.github/workflows/docs.yml)). Skipped for a pre-release. |
| `notes` | contents | Adds install lines to the GitHub release. |

- **Re-running:** each publish checks whether it's already done, so if a run fails you can re-run it to finish.
- **`latest`:** only ever moves to a higher version, on npm and on ghcr.io. A pre-release version (`1.2.0-rc.1`) goes to npm's `next` tag instead.
- **The docs site follows releases:** useheel.dev only changes when a release goes out, so it never documents a version that isn't on npm. To redeploy it, run the `docs` workflow from the Actions tab. By default it deploys the latest release tag; give it `main` to ship a fix to the site itself early.
- **Registry errors:** an error from npm or ghcr.io stops the run. It's never treated as "not published yet".

### The npm package

The package is called `useheel`, and installing it gives you the `heel` command.

- **Compiled:** Node won't strip types inside `node_modules`, so the package ships `src` compiled to `dist`. `pnpm build` does this, and `prepack` runs it.
- **Same layout:** `dist` keeps `src`'s layout. The data files `src` reads at runtime, like the looks_like weights and the migrations, are copied beside the compiled modules.
- **Which code runs:** `bin/heel.js` runs `src` when it's there (a checkout or the OCI image) and `dist` otherwise.
- **Checked on every PR:** the `npm package installs and serves` CI job runs the smoke test.

### Setup

These are needed once per repository:

| What | Where | Why |
| --- | --- | --- |
| `RELEASE_TOKEN` | Repository secret: a fine-grained GitHub token for this repository with read and write access to **Contents** and **Pull requests** | Release PRs are opened from your account, so CI runs on them. With the default token they're opened by `github-actions[bot]`, and CI doesn't run. |
| npm trusted publisher | npmjs.com, `useheel` package settings: GitHub Actions, `akhileshrangani4/heel`, workflow `release.yml`, no environment | npm accepts publishes from the workflow with no stored token. |
| `NPM_TOKEN` (first release only) | Repository secret: a granular npm token that can publish | npm doesn't allow a trusted publisher before the package exists. After the first release, add the trusted publisher, then delete this secret and revoke the token. |
| Vercel project | Vercel: project `useheel` on your personal team, Root Directory `docs/site`. Repository secrets `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` and `VERCEL_TOKEN` (a token scoped to that team) | The `docs` job deploys useheel.dev and points the domain at the new deployment. |
| Public image | GitHub, the `heel` container package's settings | GitHub creates container packages as private. Make it public after the first release, so `docker pull` works without signing in. |
