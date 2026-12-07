/**
 * The invariants (from the spec's requirements map, REQ I-xx) that must each
 * have at least one passing test tagged with the id in its title, e.g.
 * `it("I-03: rejects an unknown token", …)`. `pnpm test:invariants` fails
 * when a listed id has no tagged test, or a test names an id not listed here.
 *
 * Each deliverable adds the ids its acceptance criteria cite; never remove
 * one, since a listed invariant stays a release requirement.
 */
export const REQUIRED_INVARIANTS: Readonly<Record<string, string>> = {
  // D1: foundation
  "I-02": "Credentials are encrypted at rest and never written to logs.",
  "I-03": "A missing, unknown or revoked agent token is rejected before rules run.",
  "I-04": "Counters, pending and standing approvals, and pause state survive a restart.",
  "I-73": "Every decision kind writes a complete audit row.",
  // D4a: human-plane UI (the render side; D4 adds the server-side proofs)
  "I-56":
    "Deciding needs a passkey assertion bound to the call hash; no control decides without one.",
  "I-57": "The approval page shows the full arguments, never truncated.",
  // D4: approvals, standing approvals, pause and the human plane
  "I-14":
    "A standing approval sits just above its parent rule: a deny above that rule, or any org deny, still wins.",
  "I-15":
    "A standing approval only turns its own parent rule's `ask` into `allow`; it never allows a call that rule doesn't ask about.",
  "I-16":
    "A standing approval lapses when its parent rule is edited in any way or deleted, and stays lapsed if the rule returns changed; moving the rule unchanged keeps it.",
  "I-50": "An ask returns pending at once, and nothing reaches the upstream.",
  "I-53":
    "Approving executes nothing by itself; only the identical call, sent again, runs. A different call doesn't use the approval.",
  "I-54":
    "An approved call executes at most once, even under concurrent re-sends or when the upstream fails; the next identical call is a new call, and a re-send that is now denied leaves the approval unused.",
  "I-55":
    "A pending request expires after its TTL (24 h) and an unused approval 1 h after the decision, both configurable; an expired request returns `expired`, can't be approved and is audited.",
  "I-58":
    "A passkey is enrolled only through a one-time link from the admin socket; the sign-in page can't start enrollment and a link can't be reused. A live agent token, static or OAuth, sent as a Bearer header, the session cookie or a query parameter, opens no human-plane route: every route outside sign-in, enrollment links, the app shell and OAuth's endpoints answers it as signed out and changes nothing, and `/oauth/token` doesn't take it as a code or refresh token.",
  "I-60":
    "A pause is checked before the rules: every call in its scope returns `paused` and reaches no upstream, even an already-approved one.",
  "I-61":
    "Approving a request in a paused scope is refused; denying still works, and a pause on another agent doesn't block the decision.",
  "I-63":
    "After resume, pending requests become approvable again unless their TTL passed, and nothing called during the pause is replayed.",
  // D2: rules engine
  "I-10": "A call that matches no rule is denied.",
  "I-12": "An org rule with `then: allow` is a load error.",
  "I-13": "An org deny beats every owner rule, standing approval and watch mode.",
  "I-18": "A check on a field the call doesn't have doesn't match.",
  "I-23": "A state check on a service with no built-in definition is a load error.",
  "I-71":
    "Global watch lets owner-rule and default-deny outcomes run; it never relaxes org rules or fail-closed denies.",
  "I-72": "A `watch: true` rule never decides a call.",
  // D10a: looks_like detector (module level; D10b proves the hide path)
  "I-44":
    "When the looks_like classifier errors, times out, isn't loaded or is unsure, the verdict is `uncertain` (hidden), never `no_match`.",
  // D9a-1b: Gmail reads
  "I-40":
    "`hide` runs on every allowed call's response wherever the shape is known, whichever rule allowed it.",
  "I-41":
    "List, search and thread responses never include a hidden item's sender, subject, body or id; one placeholder gives the count.",
  "I-42": "Fetch-by-id aimed at a hidden message is denied, the same way as a missing one.",
  // D9a-2: Gmail sending
  "I-19":
    "`email.send` covers send, reply, reply-all, forward and draft send; recipients are To ∪ Cc ∪ Bcc, so a Bcc-only address trips `any_domain_in`.",
  "I-21":
    "`all_in_thread` fails when any recipient wasn't on a message the account sent in that thread, and always for a new message.",
  // D9a-3: Gmail removes, labels and filters
  "I-70":
    "A built-in tool that outlives revoking heel (a forwarding filter) is denied unless a rule names it; a broad allow doesn't.",
  // D6a: code mode
  "I-27":
    "Each call in a code-mode script is checked and counted on its own, so a loop meets the same limits as a batch.",
  "I-59":
    "An ask stops a code-mode script at that call; try/except can't swallow it, and nothing after it runs until the approval is decided and the agent resumes the parked script, whose call then goes through the pipeline again.",
  "I-62": "A pause stops a code-mode script at its next heel call.",
  // D10b: hide path
  "I-43":
    "`looks_like` can only add items to the hidden set; no verdict allows a call or un-hides an item.",
  // D3: decision pipeline and counts
  "I-24": "A count sums items, not calls, and includes the current call.",
  "I-25": "A `per: hour` count ignores the run id.",
  "I-26": "A call with no run id never matches a `per: run` condition.",
  "I-51":
    "Re-sending the identical call joins its pending request: the hash is stable when keys are reordered.",
  "I-52": "A call that differs in any argument, the account or the tool is a separate request.",
  // D5a: MCP agent plane
  "I-01":
    "With heel stopped, a call fails and nothing reaches the upstream; no fallback path forwards it.",
  "I-20":
    "`kind: read` matches only tools a built-in definition marks read-only, never an unknown server's.",
  "I-74": "Two accounts of one provider are separate namespaces; a call names exactly one account.",
  // D7: HTTP proxy
  "I-46":
    "A hide rule on a response whose shape heel doesn't know (an OpenAPI operation with no `x-heel-hide` mapping) hides nothing; the response passes through as it is. When the hide entries that apply to an HTTP account exist and some of its operations (other than `x-heel-kind: write`) have no mapping, `heel rules check` and the rules-load log warn with that account and count, and its row on the connections page says so and lists them; rules still load and decide as before.",
  // D8a: CLI sandbox core (D8b adds the `heel run` enforcement proofs)
  "I-30": "No shell runs a command: `sh -c …` is matched as `sh`, never as its inner command.",
  "I-31": "Every command form that prints a credential is classified as such, in any flag order.",
  "I-32": "Flags are parsed before matching, in any position.",
  "I-34": "The agent can't swap the binary or read the credential environment.",
  // Credentials at the egress proxy: gh and local MCP servers with credential hosts
  "I-75":
    "A sandboxed program whose credential heel adds at its egress proxy never receives the token's bytes: not in its environment, files, arguments, bwrap options or any fd.",
  // Renaming an agent: rules name agents, so a name keeps one meaning
  "I-76": "A rename never frees a name for another agent.",
  // The macOS sandbox (Seatbelt)
  "I-77":
    "On macOS a sandboxed program can't read, write or stat heel's home or any other file of heel's state heel.yaml names (database, master key, secret files), even when a grant would cover it or a path names it in another case (heel compares paths in the disk's own case and without case, as Seatbelt does, and denies its state after every grant but a work root inside its home), reads nothing of Homebrew's etc or var, and reaches the network only through heel's egress proxy on its own port on IPv4 loopback. A sandbox-exec that runs programs without enforcing its profile fails the boot probe, so nothing runs unsandboxed.",
  "I-78":
    "On macOS no credential sits in a process environment a sandboxed program could read: env delivery is refused before approval and before the credential is decrypted, and the sandbox stays off while heel's own environment holds one of its secrets.",
  "I-79":
    "On macOS a sandboxed program can't get the system to fetch or connect for it: its profile grants no trust service, and the boot probe fails if a direct connection (to 127.0.0.1 or [::1]) or a certificate check reaches a local listener from inside the sandbox, or if either trial didn't run as it does when refused.",
  // heel run's token and address in Claude Code's settings (--client claude-code)
  "I-80":
    "An agent's heel token and address (`HEEL_TOKEN`, `HEEL_URL`) never reach a sandboxed program: the program gets only the environment its spec names, never heel's own, `heel run` sends heel no environment, `heel start` leaves both out of heel's, and on macOS the program can't read Claude Code's settings in the user's home.",
  // Approving a connection and the rules that name it with one passkey (#257)
  "I-81":
    "One passkey connects an account and adds the agent's rule proposal that names it, both or neither: the assertion is bound to the request's hash and the rules file's sha, a changed request, a replaced or changed proposal or a failed write refuses it with nothing connected and the file as it was, and it can't be used to connect alone.",
  // One heel: admin commands reach a heel that runs as its own user through sudo (#387, #388)
  "I-82":
    "An admin command the person's heel runs as heel's own user runs only the root-owned Node and heel in the install, through sudo from `/`, with an empty environment but for heel's home and checked terminal settings: no PATH, NODE_OPTIONS, folder or program of the person's reaches heel's user, and an install that isn't root's alone (the binaries, their real paths and every folder above them) is refused before sudo runs.",
  "I-83":
    "Through heel's own user, an agent's token reaches the person's app and Claude Code settings only from the person's own process: heel's user hands it back over a pipe and writes no app's config or settings, the person's settings token goes to it only as a hash, and `--client` refuses to run as root.",
  // heel never runs as the person's own account by default (#387)
  "I-84":
    "`heel serve`, `heel start` and `heel restart` refuse to run as a person's own account (UID 500 and up on macOS, 1000 and up on Linux, and on Windows any account but SYSTEM, LocalService, NetworkService and service accounts such as heel's own `NT SERVICE\\heel`, or one whose SID heel can't read), where their agents run too, unless `--as-me` is passed, and `heel start --as-me` passes it to the heel it starts; restart refuses before it stops anything, and heel's own user, root, system accounts and the container image run as before.",
  // One heel on the PATH: the launcher sudo heel install writes, which runs the install's heel
  "I-85":
    "The `heel` that `sudo heel install` puts on the PATH (`/usr/local/bin/heel`) is a file of root's that no one else can write, in folders only root can change, and runs only the install's own Node and heel by absolute path; where its folder or one above isn't root's alone, or its path holds anything heel install didn't write, heel install refuses before changing anything.",
  // A Windows pipe name can be taken while heel is stopped (ADR 0015)
  "I-86":
    "On an admin pipe, the client sends no command until the other end proves it can read heel's pipe key, and heel hears none from a client that hasn't proved the same: each side answers the other's random challenge with an HMAC under the key, so a program that took heel's pipe name, or connected without the key, learns nothing and gets nothing done; heel won't start when its pipe name is already taken.",
  // heel install on Windows: heel as a service with an account of its own (#433)
  "I-87":
    "`heel install` on Windows runs heel as the virtual service account `NT SERVICE\\heel`, with its data in a folder whose protected DACL grants only SYSTEM, Administrators and that account; it reads Windows' folders from the registry, runs every program by absolute path with only System32 and its own folder on the PATH, installs heel from npm's registry with an npmrc of its own, uses Node and WinSW only once they match their SHA-256s, refuses to move a home holding links, and deletes the person's old heel only after the new one answers.",
  // Admin commands on Windows elevate through Windows' prompt (#433)
  "I-88":
    "On Windows, where `heel install` set heel up, an admin command typed outside an elevated terminal runs again elevated, through Windows' prompt, in a window of its own, as the install's own Node and heel, and only once SYSTEM, Administrators and TrustedInstaller alone own and can change them and the folders they're in; with no terminal, as in an agent's shell, it raises no prompt and runs nothing; from an elevated terminal it reaches heel's data without HEEL_HOME, and start, stop and restart ask the service.",
};
