import Link from 'next/link';
import { longDate, releases } from '@/lib/changelog';
import type { Item, ItemState, Status } from '@/lib/roadmap';

const STATUS: Record<Status, { label: string; sticker: string }> = {
  done: {
    label: 'done',
    sticker:
      'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  },
  now: {
    label: 'now',
    sticker:
      'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300',
  },
  next: {
    label: 'next',
    sticker:
      'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-900 dark:bg-indigo-950 dark:text-indigo-300',
  },
  later: {
    label: 'later',
    sticker:
      'border-neutral-300 bg-white text-neutral-600 dark:border-white/15 dark:bg-white/5 dark:text-neutral-300',
  },
};

export const underline =
  'underline decoration-neutral-300 underline-offset-4 hover:decoration-current dark:decoration-neutral-600';

export function Sticker({ status, tilt = '' }: { status: Status; tilt?: string }) {
  return (
    <span
      className={`inline-block rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${STATUS[status].sticker} ${tilt}`}
    >
      {STATUS[status].label}
    </span>
  );
}

const SQUARE: Record<ItemState | 'planned', string> = {
  shipped: 'bg-emerald-500',
  started:
    'bg-[linear-gradient(135deg,var(--color-amber-400)_50%,transparent_50%)] ring-1 ring-amber-400 ring-inset',
  planned: 'ring-1 ring-black/15 ring-inset dark:ring-white/20',
};

/** A phase's own section shows its squares a little larger than its card does. */
function squareSize(large: boolean): string {
  if (large) return 'size-3';
  return 'size-2.5';
}

/** ` · 2 under way`, when any item has started. */
function underWay(started: number): string {
  if (started === 0) return '';
  return ` · ${started} under way`;
}

/** One square per item: filled when shipped, half when started, empty when not yet. */
export function Progress({ items, large = false }: { items: Item[]; large?: boolean }) {
  const shipped = items.filter(([, , s]) => s === 'shipped').length;
  const started = items.filter(([, , s]) => s === 'started').length;
  const size = squareSize(large);
  return (
    <div>
      <div aria-hidden className="flex flex-wrap gap-1">
        {items.map(([title, , state]) => (
          <span key={title} className={`${size} rounded-[3px] ${SQUARE[state ?? 'planned']}`} />
        ))}
      </div>
      <p className="mt-2 font-mono text-[11px] text-neutral-500 tabular-nums">
        {shipped} of {items.length} shipped
        {underWay(started)}
      </p>
    </div>
  );
}

const MARK: Record<ItemState | 'planned', { glyph: string; className: string; label: string }> = {
  shipped: { glyph: '✓', className: 'text-emerald-600 dark:text-emerald-400', label: 'shipped' },
  started: { glyph: '◐', className: 'text-amber-600 dark:text-amber-400', label: 'under way' },
  planned: { glyph: '○', className: 'text-neutral-400', label: 'not started' },
};

function Row({ item: [title, detail, state] }: { item: Item }) {
  const mark = MARK[state ?? 'planned'];
  return (
    <li className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 border-t border-black/[0.06] py-4 first:border-t-0 dark:border-white/[0.08]">
      <span aria-label={mark.label} className={`font-mono text-sm leading-6 ${mark.className}`}>
        {mark.glyph}
      </span>
      <div>
        <p className="font-medium leading-6">{title}</p>
        <p className="mt-0.5 text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
          {detail}
        </p>
      </div>
    </li>
  );
}

/** The items still to ship, when there are any. */
function openList(open: Item[]) {
  if (open.length === 0) return null;
  return (
    <ul>
      {open.map((item) => (
        <Row key={item[0]} item={item} />
      ))}
    </ul>
  );
}

/** A line between the open items and the shipped fold, when open items sit above it. */
function foldLine(openCount: number): string {
  if (openCount === 0) return '';
  return 'border-t border-black/[0.06] dark:border-white/[0.08]';
}

/** What shipped, folded away; open from the start when nothing else is left. */
function shippedFold(shipped: Item[], openCount: number) {
  if (shipped.length === 0) return null;
  return (
    <details className="group" open={openCount === 0}>
      <summary
        className={`flex cursor-pointer list-none items-center gap-2 py-4 font-mono text-xs text-neutral-500 hover:text-neutral-900 dark:hover:text-white [&::-webkit-details-marker]:hidden ${foldLine(openCount)}`}
      >
        <span className="text-emerald-600 dark:text-emerald-400">✓</span>
        {shipped.length} shipped
        <span className="transition-transform group-open:rotate-90">›</span>
      </summary>
      <ul>
        {shipped.map((item) => (
          <Row key={item[0]} item={item} />
        ))}
      </ul>
    </details>
  );
}

/** What's under way first, then what's planned; what shipped folds away below. */
export function Items({ items }: { items: Item[] }) {
  const open = [
    ...items.filter(([, , s]) => s === 'started'),
    ...items.filter(([, , s]) => s === undefined),
  ];
  const shipped = items.filter(([, , s]) => s === 'shipped');
  return (
    <div>
      {openList(open)}
      {shippedFold(shipped, open.length)}
    </div>
  );
}

/** `+ 2 more new`, when the release added more than the four listed. */
function moreNew(added: number): string {
  if (added <= 4) return '';
  return `+ ${added - 4} more new`;
}

/** The comma between more new and fixed, when both show. */
function comma(added: number, fixed: number): string {
  if (added > 4 && fixed > 0) return ', ';
  return '';
}

/** `3 fixed`, when the release fixed anything. */
function fixedCount(fixed: number): string {
  if (fixed === 0) return '';
  return `${fixed} fixed`;
}

/** What the list of new changes leaves out, when it leaves anything out. */
function leftOut(added: number, fixed: number) {
  if (added <= 4 && fixed === 0) return null;
  return (
    <p className="text-white/40">
      {moreNew(added)}
      {comma(added, fixed)}
      {fixedCount(fixed)}
    </p>
  );
}

/** The latest release, as `heel update` would put it, linking to the changelog. */
export function JustShipped() {
  const [latest] = releases();
  if (latest === undefined) return null;
  const added = latest.groups.find((g) => g.kind === 'new')?.changes ?? [];
  const fixed = latest.groups.find((g) => g.kind === 'fixed')?.changes ?? [];
  return (
    <section className="mx-auto mt-16 max-w-[880px] px-5">
      <div className="overflow-hidden rounded-xl border border-black/10 bg-[#141414] text-[#e8e8e6] shadow-[0_24px_60px_-28px_rgba(0,0,0,0.45)] dark:border-white/10">
        <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-3">
          <span className="size-3 rounded-full bg-[#ff5f57]" />
          <span className="size-3 rounded-full bg-[#febc2e]" />
          <span className="size-3 rounded-full bg-[#28c840]" />
          <span className="ml-3 font-mono text-xs text-white/40">just shipped</span>
        </div>
        <div className="px-5 py-5 font-mono text-[12.5px] leading-[1.9] sm:px-6">
          <p>
            <span className="text-white/35">$ </span>heel update
          </p>
          <p className="text-emerald-400">
            heel is now {latest.version}
            <span className="text-white/35"> · {longDate(latest.date)}</span>
          </p>
          <ul className="mt-1">
            {added.slice(0, 4).map((change) => (
              <li key={change.text} className="flex gap-3">
                <span className="text-emerald-400">+</span>
                <span className="min-w-0 text-white/80">{change.text}</span>
              </li>
            ))}
          </ul>
          {leftOut(added.length, fixed.length)}
        </div>
      </div>
      <p className="mt-3 text-sm text-neutral-500">
        <Link href="/changelog" className={underline}>
          full changelog →
        </Link>
      </p>
    </section>
  );
}
