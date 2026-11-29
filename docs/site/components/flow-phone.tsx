import { Check, Fingerprint, Smartphone } from 'lucide-react';
import type { Step } from '@/components/flow-scenarios';

/** The phone lights up while it holds the call, and is a dashed outline otherwise. */
function phoneLook(phoneOn: boolean): string {
  if (phoneOn) return 'border-black/15 bg-neutral-950 shadow-lg dark:border-white/15';
  return 'border-dashed border-black/15 bg-transparent dark:border-white/15';
}

/** The approve button turns green once you approve. */
function buttonLook(approved: boolean): string {
  if (approved) return 'bg-emerald-500 text-white';
  return 'bg-white/10 text-white/80';
}

/** What the dark phone says: only the call that asks will reach it. */
function idleLabel(asks: boolean): string {
  if (asks) return 'your phone';
  return 'your phone stays quiet';
}

/** The fingerprint pulses while the phone waits for you. */
function pulse(step: Step): string {
  if (step === 'phone') return 'animate-pulse';
  return '';
}

function ApproveLabel({ approved, step }: { approved: boolean; step: Step }) {
  if (approved) {
    return (
      <>
        <Check className="size-3.5 shrink-0" /> approved
      </>
    );
  }
  return (
    <>
      <Fingerprint className={`size-4 ${pulse(step)}`} /> approve
    </>
  );
}

function Screen({ asks, phoneOn, approved, step }: { asks: boolean; phoneOn: boolean; approved: boolean; step: Step }) {
  if (!phoneOn) {
    return (
      <div className="flex items-center gap-2 rounded-[16px] px-3 py-3 text-[11px] text-neutral-400">
        <Smartphone className="size-3.5 shrink-0" />
        {idleLabel(asks)}
      </div>
    );
  }
  return (
    <div className="rounded-[16px] bg-neutral-900 p-3 text-white">
      <div className="flex items-center gap-1.5 text-[10px] text-white/50">
        <Smartphone className="size-3" /> heel · now
      </div>
      <div className="mt-1 text-xs font-medium">Send an email?</div>
      <div className="text-[11px] text-white/60">to alex@work.com</div>
      <div
        className={`mt-3 flex h-8 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition-colors duration-500 ${buttonLook(approved)}`}
      >
        <ApproveLabel approved={approved} step={step} />
      </div>
    </div>
  );
}

/** Your phone in the flow demo: it buzzes with the call only when a rule asks. */
export function Phone({
  asks,
  phoneOn,
  approved,
  step,
}: {
  asks: boolean;
  phoneOn: boolean;
  approved: boolean;
  step: Step;
}) {
  // Holds the phone's full height either way, so nothing below jumps when it buzzes.
  return (
    <div aria-hidden={!phoneOn} className="min-h-[162px]">
      <div aria-hidden className="mx-auto h-6 w-px border-l border-dashed border-black/15 dark:border-white/20" />
      <div
        className={`relative z-10 mx-auto w-[220px] rounded-[22px] border p-2 transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${phoneLook(phoneOn)}`}
      >
        <Screen asks={asks} phoneOn={phoneOn} approved={approved} step={step} />
      </div>
    </div>
  );
}
