# Renaming an agent needs no passkey, and old names stay reserved

2026-11-29, settled by Avi for #254 (#337).

An owner renames an agent with `heel agent rename` or from the Agents page, with no passkey. The agent keeps its id, so its tokens, grants, workdirs and history carry over.

- Rules pick agents by name, so a rename can change which rules apply. The web dialog says how many rules name the old name, and asks again when rules already name the new one. It does not ask for a passkey: the owner is renaming their own agent, and `heel agent add` and `heel agent workdir` need none either. Anyone with the admin socket can edit the rules file directly.
- An old name is never free again. It goes in `retired_agent_names`, and no new agent, other agent's rename or OAuth auto-naming can take it, since that agent would inherit every rule written for the old one. The agent that had it may take it back, to undo a typo. Invariant I-76 checks this.
- An agent asking to rename itself (#255) is different: there the agent picks the name, so the owner approves it with a passkey.

Turned down: a passkey for every rename (friction for a change the owner makes to their own agent), and blocking a rename while rules name the old name (it pushes rule edits onto every rename).
