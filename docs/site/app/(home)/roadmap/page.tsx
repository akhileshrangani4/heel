import type { Metadata } from 'next';
import { Items, JustShipped, Progress, Sticker, underline } from '@/components/roadmap';
import { SiteFooter } from '@/components/site-footer';
import { EXPLORING, PHASES, type Status, UPDATED } from '@/lib/roadmap';
import { githubUrl } from '@/lib/shared';

export const metadata: Metadata = {
  title: 'Roadmap',
  description:
    'What heel is building next: an agent that sets heel up while you approve every change, then a public launch and fewer setup steps.',
  alternates: { canonical: '/roadmap' },
};

/** A phase's card in the row at the top; the current phase stands out. */
function cardLook(isCurrent: boolean): string {
  if (isCurrent) {
    return 'border-amber-300 bg-white shadow-[0_12px_30px_-18px_rgba(180,120,0,0.5)] dark:border-amber-800 dark:bg-white/10';
  }
  return 'border-black/10 bg-white/70 hover:bg-white dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10';
}

/** A phase's dot on the line above the cards: filled when done, amber when current. */
function dotLook(status: Status, isCurrent: boolean): string {
  if (status === 'done') return 'border-emerald-500 bg-emerald-500';
  if (isCurrent) return 'border-amber-500 bg-white dark:bg-neutral-900';
  return 'border-black/20 bg-white dark:border-white/25 dark:bg-neutral-900';
}

/** The current phase's sticker sits at a slant. */
function tilt(isCurrent: boolean): string {
  if (isCurrent) return '-rotate-3';
  return '';
}

/** What a phase's gate is called: the last phase's ends the roadmap. */
function gateLabel(isLast: boolean, status: Status): string {
  if (isLast) return 'done when';
  if (status === 'done') return 'gate · met';
  return 'gate';
}

export default function RoadmapPage() {
  const current = PHASES.findIndex((p) => p.status === 'now');
  return (
    <main className="relative flex-1 overflow-x-clip">
      <section className="mx-auto flex max-w-[1100px] flex-col items-center px-5 pt-16 text-center sm:pt-24">
        <h1 className="rise text-[clamp(3rem,10vw,5.5rem)] leading-none font-semibold tracking-[-0.06em]">
          roadmap
        </h1>
        <p
          className="rise mt-4 max-w-xl text-lg text-neutral-600 dark:text-neutral-300"
          style={{ animationDelay: '60ms' }}
        >
          approvals you can read are done. now: an agent that sets heel up while you approve every
          change.
        </p>
        <p className="rise mt-3 text-xs text-neutral-400" style={{ animationDelay: '120ms' }}>
          updated {UPDATED} · plans change as we learn
        </p>
      </section>

      <nav
        aria-label="phases"
        className="rise mx-auto mt-14 max-w-[1100px] px-5"
        style={{ animationDelay: '180ms' }}
      >
        <ol className="relative grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:gap-0">
          <span
            aria-hidden
            className="pointer-events-none absolute top-[1.15rem] right-[12.5%] left-[12.5%] hidden h-px bg-black/10 lg:block dark:bg-white/15"
          />
          {PHASES.map((phase, i) => (
            <li key={phase.name} className="relative lg:px-2">
              <a
                href={`#phase-${i + 1}`}
                className={`group block h-full rounded-xl border p-4 text-left transition-colors lg:mt-8 ${cardLook(i === current)}`}
              >
                <span
                  aria-hidden
                  className={`absolute top-3 left-1/2 hidden size-3 -translate-x-1/2 rounded-full border-2 lg:block ${dotLook(phase.status, i === current)}`}
                />
                <span className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-neutral-400">phase {i + 1}</span>
                  <Sticker status={phase.status} />
                </span>
                <span className="mt-2 block font-semibold tracking-[-0.02em]">{phase.name}</span>
                <span className="mt-3 block">
                  <Progress items={phase.items} />
                </span>
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <JustShipped />

      {PHASES.map((phase, i) => (
        <section
          key={phase.name}
          id={`phase-${i + 1}`}
          className="mx-auto mt-24 grid max-w-[1100px] scroll-mt-24 grid-cols-[minmax(0,1fr)] items-start gap-8 px-5 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] md:gap-14"
        >
          <div className="md:sticky md:top-24">
            <div className="flex items-center gap-3">
              <Sticker status={phase.status} tilt={tilt(i === current)} />
              <span className="font-mono text-xs text-neutral-400">phase {i + 1}</span>
            </div>
            <h2 className="mt-3 text-3xl font-semibold tracking-[-0.04em] sm:text-4xl">
              {phase.name}
            </h2>
            <p className="mt-4 max-w-md leading-relaxed text-neutral-600 dark:text-neutral-300">
              {phase.summary}
            </p>
            <div className="mt-6">
              <Progress items={phase.items} large />
            </div>
            <p className="mt-6 max-w-md rounded-lg bg-black/[0.03] px-4 py-3 text-sm leading-relaxed text-neutral-600 dark:bg-white/5 dark:text-neutral-400">
              <span className="font-mono text-[11px] text-neutral-400">
                {gateLabel(i === PHASES.length - 1, phase.status)}
              </span>
              <br />
              {phase.gate}
            </p>
          </div>
          <Items items={phase.items} />
        </section>
      ))}

      <section className="mx-auto mt-24 grid max-w-[1100px] grid-cols-[minmax(0,1fr)] items-start gap-8 px-5 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] md:gap-14">
        <div>
          <span className="font-mono text-xs text-neutral-400">exploring</span>
          <h2 className="mt-3 text-3xl font-semibold tracking-[-0.04em] sm:text-4xl">
            open questions
          </h2>
          <p className="mt-4 max-w-md leading-relaxed text-neutral-600 dark:text-neutral-300">
            ideas we’re researching. none is promised yet.{' '}
            <a href={`${githubUrl}/issues`} className={underline}>
              tell us what you need
            </a>
            .
          </p>
        </div>
        <ul>
          {EXPLORING.map(([title, detail]) => (
            <li
              key={title}
              className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 border-t border-black/[0.06] py-4 first:border-t-0 dark:border-white/[0.08]"
            >
              <span aria-hidden className="font-mono text-sm leading-6 text-indigo-500">
                ?
              </span>
              <div>
                <p className="font-medium leading-6">{title}</p>
                <p className="mt-0.5 text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
                  {detail}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <div className="pb-24" />
      <SiteFooter />
    </main>
  );
}
