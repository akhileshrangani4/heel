/** The rules the agent plane tests run under: reads allowed, deletes asked. */

export const READS_ALLOWED = `rules:
  - match: { tool: search_notes }
    then: allow
  - match: { tool: echo_auth }
    then: allow
  - match: { tool: delete_note }
    then: ask
`;
