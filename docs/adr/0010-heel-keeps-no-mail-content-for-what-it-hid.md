# heel keeps no mail content for what it hid

2026-11-29, Avi, for #258.

An owner needs to check what a hide entry hid: a `looks_like` entry may hide a receipt that isn't a password reset, and the agent can't tell them. So heel keeps a log of what it hid. It keeps as little as it can.

For each hidden message heel stores the account's owner, the account, the hide entry, the verdict (`matched` or `uncertain`), the message's id and when it was hidden. Nothing else: no sender, subject or body. Rows are kept 30 days, pruned on each write and when heel starts.

- **Sender and subject are fetched live.** When the owner opens what an entry hid, heel reads each message by id with the account's credential, the same way a call does. Mail deleted since shows as "no longer in the mailbox". Gmail and Outlook work this way.
- **HTTP accounts are the exception.** heel knows an API's response shape from its `x-heel-hide` mapping, but no way to fetch one item by id. There, the row also holds the sender and subject, sealed with the vault key and bound to the row and account. Without an `id` path in the mapping, the row's id is a keyed digest of the sender and subject (HMAC under a key derived from the vault key), so an item hidden again is still one row and the digest can't be checked against a guess without the vault key. When heel can't read those either, the account's unreadable items share one row per entry.
- **The entry is named by a key**, the hash of the entry as written less its `except`. Line numbers and positions move when other entries change; the key holds, and leaving a sender out of an entry keeps its history. Editing what the entry matches makes a new key. The key is a hash of the owner's own rule, not of mail.
- **A message heel couldn't judge** (a field hiding needs is missing) is hidden under no entry. It is stored as `uncertain` under the entry key `unjudged`. `unparseable` (an address that didn't parse) is stored as `uncertain` too.
- **Who sees it:** only the account's owner, in the web app. The log is never written to the audit log, which admins export, and never returned to an agent (I-41, I-42).
- **A failed write changes nothing:** the message stays hidden, and heel logs that the write failed without the message's id.

This replaces the in-memory counts heel kept since it started, which were global, reset on restart and showed every signed-in person the same totals.

Turned down:

- Storing sender and subject for every account: simpler to show, but it copies mail metadata into heel's database for 30 days when the mailbox already has it.
- Sealing everything with the vault key: it still keeps the content, and live lookup works for the services most people hide in.
- Keying rows by file and line, or by position: both point at the wrong entry after an edit.
