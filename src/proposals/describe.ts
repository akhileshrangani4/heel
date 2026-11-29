/** How a proposal is named in notifications, `heel status` and the approval page. */

function counted(count: number, one: string, many: string): string {
  if (count === 1) return one;
  return `${count} ${many}`;
}

/** Pure: "2 new rules", "a hide entry", "a new rule, a hide entry and 2 workdirs". */
export function describeProposal(rules: number, hide: number, workdirs = 0): string {
  const parts: string[] = [];
  if (rules > 0) parts.push(counted(rules, "a new rule", "new rules"));
  if (hide > 0) parts.push(counted(hide, "a hide entry", "hide entries"));
  if (workdirs > 0) parts.push(counted(workdirs, "a workdir", "workdirs"));
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
