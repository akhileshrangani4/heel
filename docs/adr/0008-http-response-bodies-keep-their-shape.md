# HTTP response bodies keep their shape

2026-11-29, settled while converting `src/web` (#318). Narrows [0007](0007-the-result-shape.md), which covers functions inside heel, not what heel sends over the wire.

The web routes answer a refused request with `c.json({ ok: false, message }, status)`. There are 71 of them in `src/web`. They have no `code`. The page script in `src/web/ui/client.ts` reads `json.ok` and shows `json.message`, and the HTTP status tells it what kind of failure it was.

These bodies stay as they are:

- A response body is a contract with code that heel does not ship in the same process: the page script in a browser tab that loaded before an upgrade, an agent, a script someone wrote against heel. Changing it breaks them; changing an internal result breaks nothing a compiler can't find.
- The status code already does the job `code` does inside heel. Adding `code` to every body would be a second way to say the same thing.

So a route turns an internal `Failure` into a body at the boundary: it picks the status from `code` and sends `{ ok: false, message }`. It never sends the `Failure` object itself, since a failure may carry fields meant only for heel (an issue list, a pause scope).

The same goes for what agents see through MCP and the HTTP proxy: denial text and tool errors keep their wording and shape, as 0003 already requires.

How it is checked: route tests and `pnpm test:browser` assert status codes and bodies, so a changed body fails them.

Turned down:

- Adding `code` to every body now: it would change the wire format with no reader that needs it. If a client ever needs to branch on more than the status, a new record adds `code` to the bodies, as an addition old clients ignore.
