import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * heel's releases, from release-please's CHANGELOG.md (copied into
 * content/ by scripts/sync.mjs). Parsing is pure so the page and the
 * roadmap's "latest release" read the same thing.
 */

export type ChangeKind = 'new' | 'fixed' | 'docs' | 'other';

export interface Change {
  /** The conventional-commit scope, e.g. `web`, when there is one. */
  scope: string | null;
  text: string;
  pr: { number: number; url: string } | null;
}

export interface Release {
  version: string;
  /** ISO date, YYYY-MM-DD, in UTC, as release-please writes it. */
  date: string;
  /** When it shipped, to the second (ISO), for the reader's own time zone; null when unknown. */
  time: string | null;
  /** The GitHub compare link, when release-please gave one. */
  compareUrl: string | null;
  groups: { kind: ChangeKind; changes: Change[] }[];
}

const KIND: Record<string, ChangeKind> = {
  Features: 'new',
  'Bug Fixes': 'fixed',
  Documentation: 'docs',
};

/** "D5a MCP agent plane…" reads as "MCP agent plane…": the D/A codes are internal plan ids. */
function plain(text: string): string {
  return text.replace(/^[AD]\d+[a-z]?(?:-\d+)?\s+/, '').replaceAll(' — ', ': ');
}

function pullRequest(body: string): Change['pr'] {
  const link = /\(\[#(\d+)\]\(([^)]+)\)\)/.exec(body);
  if (!link) return null;
  return { number: Number(link[1]), url: link[2] ?? '' };
}

export function parseChangelog(markdown: string): Release[] {
  const releases: Release[] = [];
  let release: Release | null = null;
  let group: Release['groups'][number] | null = null;
  for (const line of markdown.split('\n')) {
    const heading = /^## \[?(\d+\.\d+\.\d+)\]?(?:\(([^)]+)\))? \((\d{4}-\d{2}-\d{2})\)/.exec(line);
    if (heading) {
      release = {
        version: heading[1] ?? '',
        compareUrl: heading[2] ?? null,
        date: heading[3] ?? '',
        time: null,
        groups: [],
      };
      releases.push(release);
      group = null;
      continue;
    }
    const section = /^### (.+)$/.exec(line);
    if (section && release) {
      group = { kind: KIND[section[1]?.trim() ?? ''] ?? 'other', changes: [] };
      release.groups.push(group);
      continue;
    }
    const item = /^\* (?:\*\*([^*]+):\*\* )?(.+)$/.exec(line);
    if (item && group) {
      const body = item[2] ?? '';
      const text = body
        .replace(/\s*\(\[#\d+\]\([^)]+\)\)/g, '')
        .replace(/\s*\(\[[0-9a-f]{7,}\]\([^)]+\)\)/g, '')
        .trim();
      group.changes.push({
        scope: item[1] ?? null,
        text: plain(text),
        pr: pullRequest(body),
      });
    }
  }
  // Releases with nothing a person would notice (a version-only chore) keep
  // their place in history, with no groups.
  for (const r of releases) r.groups = r.groups.filter((g) => g.kind !== 'other');
  return releases;
}

/** The releases this site was built with. */
export function releases(): Release[] {
  const content = join(process.cwd(), 'content');
  let parsed: Release[] = [];
  try {
    parsed = parseChangelog(readFileSync(join(content, 'changelog.md'), 'utf8'));
  } catch {
    return [];
  }
  let times: Record<string, string> = {};
  try {
    times = JSON.parse(readFileSync(join(content, 'released.json'), 'utf8'));
  } catch {
    // Built without git history: the UTC dates stand.
  }
  return parsed.map((release) => ({ ...release, time: times[release.version] ?? null }));
}
