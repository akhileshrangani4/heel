import { Check, Fingerprint, Smartphone } from 'lucide-react';
import type { Step } from '@/components/flow-scenarios';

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
        className={`relative z-10 mx-auto w-[220px] rounded-[22px] border p-2 transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          phoneOn
            ? 'border-black/15 bg-neutral-950 shadow-lg dark:border-white/15'
            : 'border-dashed border-black/15 bg-transparent dark:border-white/15'
        }`}
      >
        {phoneOn ? (
          <div className="rounded-[16px] bg-neutral-900 p-3 text-white">
            <div className="flex items-center gap-1.5 text-[10px] text-white/50">
              <Smartphone className="size-3" /> heel · now
            </div>
            <div className="mt-1 text-xs font-medium">Send an email?</div>
            <div className="text-[11px] text-white/60">to alex@work.com</div>
            <div
              className={`mt-3 flex h-8 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition-colors duration-500 ${
                approved ? 'bg-emerald-500 text-white' : 'bg-white/10 text-white/80'
              }`}
            >
              {approved ? (
                <>
                  <Check className="size-3.5 shrink-0" /> approved
                </>
              ) : (
                <>
                  <Fingerprint className={`size-4 ${step === 'phone' ? 'animate-pulse' : ''}`} /> approve
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-[16px] px-3 py-3 text-[11px] text-neutral-400">
            <Smartphone className="size-3.5 shrink-0" />
            {asks ? 'your phone' : 'your phone stays quiet'}
          </div>
        )}
      </div>
    </div>
  );
}
