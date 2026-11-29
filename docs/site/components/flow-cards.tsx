import { Bot, Check, type LucideIcon, Mail, ShieldX } from 'lucide-react';
import type { Scenario, Step, Verdict } from '@/components/flow-scenarios';

/** The three cards in the flow demo: your agent, heel and the account the call is for. */

export const VERDICT_STYLE: Record<Verdict, string> = {
  allow:
    'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  deny: 'border-red-300 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300',
  ask: 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300',
};
const VERDICT_WORD: Record<Verdict, string> = { allow: 'allowed', deny: 'blocked', ask: 'asks you' };

/** How the call sits with what you asked for: red when it doesn't fit. */
const FITS_COLOR: Record<Verdict, string> = {
  allow: 'text-emerald-700 dark:text-emerald-400',
  ask: 'text-emerald-700 dark:text-emerald-400',
  deny: 'text-red-600 dark:text-red-400',
};
const FITS_ICON: Record<Verdict, LucideIcon> = { allow: Check, ask: Check, deny: ShieldX };

// z-10: a travelling dot passes under the cards, never over their edges.
const card =
  'relative z-10 rounded-xl border border-black/10 bg-white p-4 text-left shadow-[0_1px_2px_rgba(0,0,0,0.05)] transition-[opacity,transform,border-color,box-shadow] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] dark:border-white/10 dark:bg-neutral-900';

/** The note under the agent's call, shown once heel bounces it back. */
function blockedNote(bounced: boolean): string {
  if (bounced) return 'text-red-600 opacity-100 dark:text-red-400';
  return 'opacity-0';
}

export function AgentCard({ scenario, bounced }: { scenario: Scenario; bounced: boolean }) {
  return (
    <div className={card}>
      <div className="flex items-center gap-2 text-sm font-medium">
        <span className="grid size-7 place-items-center rounded-lg bg-neutral-100 dark:bg-white/10">
          <Bot className="size-4" />
        </span>
        your agent
      </div>
      <div className="mt-3 rounded-lg bg-neutral-50 px-3 py-2 text-xs dark:bg-white/5">
        <div className="text-[10px] text-neutral-400">wants to</div>
        <div className="font-medium">{scenario.call}</div>
        <div className="mt-0.5 truncate text-neutral-500">{scenario.detail}</div>
      </div>
      <div className={`mt-2 flex items-center gap-1.5 text-xs transition-opacity duration-300 ${blockedNote(bounced)}`}>
        <ShieldX className="size-3.5" /> blocked by heel
      </div>
    </div>
  );
}

/** heel's card lifts once it has checked the call. */
function lifted(checked: boolean): string {
  if (checked) return 'shadow-[0_12px_30px_-18px_rgba(0,0,0,0.45)]';
  return '';
}

/** Whether the call fits what you asked shows once heel has checked it. */
function fitsOpacity(checked: boolean): string {
  if (checked) return 'opacity-100';
  return 'opacity-0';
}

/** The rule box is a dashed placeholder until a rule decides. */
function ruleLook(checked: boolean, verdict: Verdict): string {
  if (checked) return VERDICT_STYLE[verdict];
  return 'border-dashed border-black/10 text-neutral-400 dark:border-white/15';
}

function ruleName(checked: boolean, rule: string): string {
  if (checked) return rule;
  return 'your rules';
}

function decision(checked: boolean, verdict: Verdict): string {
  if (checked) return VERDICT_WORD[verdict];
  return '…';
}

export function HeelCard({ scenario, step, checked }: { scenario: Scenario; step: Step; checked: boolean }) {
  const { verdict } = scenario;
  const FitsIcon = FITS_ICON[verdict];
  return (
    <div className={`${card} ${lifted(checked)}`}>
      <div className="flex items-center gap-2 text-sm font-medium">
        {/* biome-ignore lint/performance/noImgElement: a static SVG logo */}
        <img src="/heel-icon.svg" alt="" width={28} height={28} className="rounded-lg" />
        heel
        <span className="ml-auto font-mono text-[10px] text-neutral-400">
          {step === 'travel' && 'checking…'}
        </span>
      </div>
      <div
        className={`mt-3 flex items-center gap-1.5 text-[11px] transition-opacity duration-500 ${fitsOpacity(checked)} ${FITS_COLOR[verdict]}`}
      >
        <FitsIcon className="size-3.5" />
        {scenario.fits}
      </div>
      <div
        className={`mt-1.5 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition-all duration-500 ${ruleLook(checked, verdict)}`}
      >
        <span className="whitespace-nowrap">{ruleName(checked, scenario.rule)}</span>
        <span className="shrink-0 font-semibold">{decision(checked, verdict)}</span>
      </div>
    </div>
  );
}

/** The account dims once heel has blocked the call to it. */
function dimmed(verdict: Verdict, checked: boolean): string {
  if (verdict === 'deny' && checked) return 'opacity-50';
  return '';
}

/** What the account shows: waiting, then what the call did, or that heel spared it. */
function AccountState({ verdict, result, settled, checked }: { verdict: Verdict; result: string; settled: boolean; checked: boolean }) {
  if (settled && verdict === 'deny') return <span className="text-neutral-500">untouched</span>;
  if (settled) {
    return (
      <span className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
        <Check className="size-3.5" /> {result}
      </span>
    );
  }
  if (verdict === 'deny' && checked) return <span className="text-neutral-400">untouched</span>;
  return <span className="text-neutral-400">waiting</span>;
}

/** `settled` once the call has run, or the scenario has reached its last frame. */
export function AccountCard({ scenario, checked, settled }: { scenario: Scenario; checked: boolean; settled: boolean }) {
  return (
    <div className={`${card} ${dimmed(scenario.verdict, checked)}`}>
      <div className="flex items-center gap-2 text-sm font-medium">
        <span className="grid size-7 place-items-center rounded-lg bg-neutral-100 dark:bg-white/10">
          <Mail className="size-4" />
        </span>
        Gmail
      </div>
      <div className="mt-3 flex items-center gap-1.5 rounded-lg bg-neutral-50 px-3 py-2 text-xs dark:bg-white/5">
        <AccountState verdict={scenario.verdict} result={scenario.result} settled={settled} checked={checked} />
      </div>
      <p className="mt-2 text-[11px] text-neutral-400">heel holds the login; your agent never sees it.</p>
    </div>
  );
}
