'use client';

import { useEffect, useState } from 'react';

/**
 * First match decides, as an animation for the home page: a call steps down
 * the rules until one matches, and a call no rule matches is denied. The
 * same rules as the YAML file shown under "yaml", in words. Respects
 * reduced motion: each call's result, no stepping.
 */

type Verdict = 'allow' | 'deny' | 'ask';
type View = 'words' | 'yaml';

/** What this agent is for, as you'd say it; the rules below are how heel holds it to that. */
const INTENT = 'catching up on your inbox and replying to people';

const RULES: [string, Verdict][] = [
  ['reading email', 'allow'],
  ['deleting over 20 emails', 'deny'],
  ['sending email', 'ask'],
];

/** Example calls and the index of the rule that decides each; -1 for none. */
const CALLS: [string, number][] = [
  ['read the inbox', 0],
  ['send an email to alex@work.com', 2],
  ['delete 500 emails', 1],
  ['forward all new email to another address', -1],
];

const STYLE: Record<Verdict, string> = {
  allow:
    'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  deny: 'border-red-300 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300',
  ask: 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300',
};
const WORD: Record<Verdict, string> = { allow: 'allowed', deny: 'blocked', ask: 'asks you' };
const TAB: Record<View, string> = { words: 'in words', yaml: 'rules/owner.yaml' };

const STEP_MS = 450;
const HOLD_MS = 2200;

/** Where the call stops: the rule that decides it, or past the last rule when none does. */
function stopAt(target: number): number {
  if (target === -1) return RULES.length;
  return target;
}

/** With reduced motion, the call sits where it stops; otherwise it steps down the rules. */
function shownAt(reduced: boolean, stop: number, at: number): number {
  if (reduced) return stop;
  return at;
}

/** A call that has stopped holds there long enough to read. */
function delay(settled: boolean): number {
  if (settled) return HOLD_MS;
  return STEP_MS;
}

function tabLook(selected: boolean): string {
  if (selected) {
    return 'border-black/20 bg-white text-neutral-900 dark:border-white/25 dark:bg-white/10 dark:text-white';
  }
  return 'border-transparent text-neutral-500 hover:text-neutral-900 dark:hover:text-white';
}

/** A rule lights up in its verdict's colours when it decides, and outlines while the call is on it. */
function ruleLook(decided: boolean, here: boolean, decision: Verdict): string {
  if (decided) return `${STYLE[decision]} scale-[1.01] shadow-sm`;
  if (here) return 'border-black/25 bg-white dark:border-white/30 dark:bg-white/10';
  return 'border-black/10 bg-white/70 dark:border-white/10 dark:bg-white/[0.03]';
}

/** Rules the call has passed fade. */
function faded(passed: boolean): string {
  if (passed) return 'opacity-45';
  return '';
}

function Outcome({ passed, decided, decision }: { passed: boolean; decided: boolean; decision: Verdict }) {
  if (passed) return <span className="text-neutral-400">no match</span>;
  if (decided) return <span className="font-semibold">{WORD[decision]}</span>;
  return <span className="text-neutral-400">{WORD[decision]}</span>;
}

/** "anything else" turns red when the call falls past every rule. */
function fallLook(fell: boolean): string {
  if (fell) return `${STYLE.deny} border-solid`;
  return 'border-black/15 text-neutral-400 dark:border-white/15';
}

/** The verdict line shows once the call has stopped. */
function verdictOpacity(settled: boolean): string {
  if (settled) return 'opacity-100';
  return 'opacity-0';
}

function reason(target: number): string {
  if (target === -1) return ' · no rule allows it';
  return ` · rule ${target + 1} decides`;
}

/** The rules: the YAML file as it is, or in words with the call stepping down them. */
function Rules({
  view,
  yaml,
  label,
  target,
  position,
  settled,
}: {
  view: View;
  yaml: React.ReactNode;
  label: string;
  target: number;
  position: number;
  settled: boolean;
}) {
  if (view === 'yaml') return yaml;
  // RULES[-1] is undefined: a call no rule matches is blocked.
  const verdict: Verdict = RULES[target]?.[1] ?? 'deny';
  return (
    <div className="rounded-2xl border border-black/10 bg-white/60 p-4 shadow-[0_24px_60px_-32px_rgba(0,0,0,0.35)] sm:p-5 dark:border-white/10 dark:bg-white/[0.03]">
      <p className="mb-4 border-b border-black/[0.06] pb-3 text-sm dark:border-white/[0.08]">
        <span className="font-mono text-[11px] text-neutral-400">what this agent is for: </span>
        {INTENT}
      </p>
      <div className="flex items-center gap-2">
        <span className="shrink-0 font-mono text-[11px] text-neutral-400">it wants to</span>
        <span
          key={label}
          className="rise truncate rounded-full bg-neutral-900 px-3 py-1 font-mono text-xs text-white dark:bg-white dark:text-neutral-900"
        >
          {label}
        </span>
      </div>

      <ol className="mt-4 space-y-2">
        {RULES.map(([rule, decision], i) => {
          const here = position === i;
          const passed = position > i;
          const decided = settled && here;
          return (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: static rules, in order
              key={i}
              className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 text-sm transition-all duration-300 ${ruleLook(decided, here, decision)} ${faded(passed)}`}
            >
              <span className="w-4 font-mono text-[11px] text-neutral-400">{i + 1}</span>
              <span className="flex-1">{rule}</span>
              <span className="font-mono text-[11px]">
                <Outcome passed={passed} decided={decided} decision={decision} />
              </span>
            </li>
          );
        })}
        <li
          className={`flex items-center gap-3 rounded-xl border border-dashed px-3 py-2.5 text-sm transition-all duration-300 ${fallLook(position === RULES.length)}`}
        >
          <span className="w-4" />
          <span className="flex-1">anything else</span>
          <span className="font-mono text-[11px] font-semibold">blocked</span>
        </li>
      </ol>

      <p className={`mt-4 font-mono text-xs transition-opacity duration-300 ${verdictOpacity(settled)}`}>
        → {WORD[verdict]}
        <span className="text-neutral-400">{reason(target)}</span>
      </p>
    </div>
  );
}

export function RulesDemo({ yaml }: { yaml: React.ReactNode }) {
  const [view, setView] = useState<View>('words');
  const [call, setCall] = useState(0);
  /** Which rule the call is at; RULES.length means it fell past the last one. */
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(query.matches);
  }, []);

  const [label, target] = CALLS[call] ?? CALLS[0] ?? ['', -1];
  const stop = stopAt(target);
  const position = shownAt(reduced, stop, at);
  const settled = position === stop;

  useEffect(() => {
    if (reduced || paused || view !== 'words') return;
    const timer = setTimeout(() => {
      if (!settled) setAt(at + 1);
      else {
        setCall((call + 1) % CALLS.length);
        setAt(0);
      }
    }, delay(settled));
    return () => clearTimeout(timer);
  }, [at, call, settled, reduced, paused, view]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover only pauses the animation.
    <div onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div role="tablist" aria-label="how to show the rules" className="flex gap-1.5">
          {(['words', 'yaml'] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={`whitespace-nowrap rounded-md border px-2.5 py-1 font-mono text-xs transition-colors ${tabLook(view === v)}`}
            >
              {TAB[v]}
            </button>
          ))}
        </div>
        {view === 'words' && (
          <span className="hidden font-mono text-[11px] text-neutral-400 sm:inline">first match decides</span>
        )}
      </div>

      <Rules view={view} yaml={yaml} label={label} target={target} position={position} settled={settled} />
    </div>
  );
}
