/** "november 20, 2026", from YYYY-MM-DD, in the site's lowercase voice. */
export function longDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const months = [
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ];
  return `${months.at((m ?? 1) - 1)} ${d}, ${y}`;
}

/** The YYYY-MM-DD a moment falls on in a time zone (the reader's, when none is given). */
export function dayIn(time: string, timeZone?: string): string {
  return new Date(time).toLocaleDateString('en-CA', { timeZone });
}
