/** The rules and approval wait the waiting tests share. */

export const RULES = `rules:
  - match: { tool: search_notes }
    then: allow
  - match: { tool: delete_note }
    then: ask
`;

export const wait = (windowMs: number) => ({ windowMs: () => windowMs, pollMs: 10, beatMs: 30 });
