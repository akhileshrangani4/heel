# Decision records

Why heel's code is shaped the way it is. Each file is one decision: what was decided, when, why, and what was turned down. Read the ones that touch your change before you write code.

- One decision per file, numbered in order: `NNNN-what-was-decided.md`, the title a plain sentence.
- The first line under the title is the date and the PR or person that settled it.
- Never edit a decision after it lands. To change one, write a new record that says which one it replaces, and add "Replaced by NNNN" under the old title.
- Where a decision can be a check (lint, a test, a drift script), make it one, and name the check in the record.

Decisions made before this folder existed are in the project's decision log, kept outside the repo as the history of how heel came to be.

| # | Decision |
| --- | --- |
| [0001](0001-every-convention-is-a-check.md) | Every convention is a check, and a file in src has at most 300 lines |
| [0002](0002-no-ternaries.md) | No ternaries |
| [0003](0003-errors-are-values-and-catch-only-at-boundaries.md) | Errors are values, and `catch` lives only at boundaries |
| [0004](0004-database-access-lives-in-src-store.md) | Database access lives in src/store |
| [0005](0005-the-300-line-limit-covers-the-whole-repo.md) | The 300-line limit covers the whole repo |
| [0006](0006-no-ternaries-anywhere-and-how-optional-keys-are-written.md) | No ternaries anywhere, and how optional keys are written |
| [0007](0007-the-result-shape.md) | A result is `{ ok: true, ...fields }` or `{ ok: false, code, message }` |
| [0008](0008-http-response-bodies-keep-their-shape.md) | HTTP response bodies keep their shape |
| [0009](0009-renaming-an-agent-needs-no-passkey-and-old-names-stay-reserved.md) | Renaming an agent needs no passkey, and old names stay reserved |
| [0010](0010-heel-keeps-no-mail-content-for-what-it-hid.md) | heel keeps no mail content for what it hid |
| [0011](0011-the-sandbox-on-macos-is-seatbelt.md) | The sandbox on macOS is Seatbelt |
| [0012](0012-admin-commands-run-as-heels-own-user-through-sudo.md) | Admin commands run as heel's own user through sudo, and the person's process writes the person's files |
| [0013](0013-sudo-heel-install-puts-one-heel-on-the-path.md) | sudo heel install puts one heel on the PATH, and that heel upgrades the install |
| [0014](0014-on-windows-heel-runs-as-a-virtual-service-account.md) | On Windows, heel runs as a virtual service account, and admin commands need elevation |
| [0015](0015-on-windows-the-admin-pipe-proves-it-is-heel-and-winsw-is-pinned-by-hash.md) | On Windows, the admin pipe proves it is heel before a command says anything, and WinSW is pinned by its hash |
| [0016](0016-on-windows-admin-commands-elevate-in-a-window-of-their-own.md) | On Windows, admin commands elevate in a window of their own, and heel.cmd goes on the machine's PATH |
| [0017](0017-the-web-ui-follows-the-taste-in-taste-vercel.md) | The web UI follows the taste in taste/vercel, and heel's own rules win over it |
