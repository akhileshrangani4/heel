'use client';

import { useEffect, useRef, useState } from 'react';
import { AccountCard, AgentCard, HeelCard, VERDICT_STYLE } from '@/components/flow-cards';
import { Phone } from '@/components/flow-phone';
import { INTENT, reached, SCENARIOS, type Scenario, type Step, type Verdict } from '@/components/flow-scenarios';
import { Wire } from '@/components/flow-wire';

/**
 * How a call moves through heel, as a small animation for the home page:
 * the agent asks, heel checks the rules, the owner decides on their phone
 * when a rule asks, and the call runs (or doesn't). Not heel's real UI; a
 * sketch of the flow. Three scenarios cycle, and the tabs pick one.
 * Respects reduced motion: the final frame of the chosen scenario, no timer.
 */

/** The last stage under the cards: a blocked call ends blocked, any other ends done. */
const LAST_STAGE: Record<Verdict, string> = { allow: 'done', ask: 'done', deny: 'blocked' };

/** The step on screen; with reduced motion, always the final frame. */
function currentStep(steps: Scenario['steps'], stepIndex: number, reduced: boolean): Step {
  if (reduced) return 'done';
  return steps[stepIndex]?.[0] ?? 'done';
}

function tabLook(selected: boolean, verdict: Verdict): string {
  if (selected) return VERDICT_STYLE[verdict];
  return 'border-black/10 bg-white/70 text-neutral-500 hover:text-neutral-900 dark:border-white/10 dark:bg-white/5 dark:hover:text-white';
}

/** The call turns red on its way back from heel. */
function wireTone(step: Step): 'red' | 'neutral' {
  if (step === 'bounce') return 'red';
  return 'neutral';
}

/** A stage not reached yet is faint. */
function stageOpacity(on: boolean): string {
  if (on) return 'opacity-100';
  return 'opacity-40';
}

function barColor(label: string): string {
  if (label === 'blocked') return 'bg-red-500';
  if (label === 'you approve') return 'bg-amber-500';
  return 'bg-emerald-500';
}

/** How far a stage's bar fills: all the way once done, partly while under way. */
function fill(on: boolean, full: boolean): number {
  if (full) return 1;
  if (on) return 0.45;
  return 0;
}

export function FlowDemo() {
  const [index, setIndex] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(query.matches);
    const change = () => setReduced(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);

  const scenario = SCENARIOS[index] ?? SCENARIOS[0];
  const steps = scenario?.steps ?? [];
  const step = currentStep(steps, stepIndex, reduced);

  useEffect(() => {
    if (reduced || paused) return;
    const duration = steps[stepIndex]?.[1] ?? 2000;
    timer.current = setTimeout(() => {
      if (stepIndex + 1 < steps.length) setStepIndex(stepIndex + 1);
      else {
        setIndex((index + 1) % SCENARIOS.length);
        setStepIndex(0);
      }
    }, duration);
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, [index, stepIndex, steps, reduced, paused]);

  if (scenario === undefined) return null;
  const { verdict } = scenario;
  const checked = reached(step, 'check');
  const asks = verdict === 'ask';
  const phoneOn = asks && reached(step, 'phone');
  const approved = asks && reached(step, 'passkey');
  const ran = verdict !== 'deny' && reached(step, 'run');
  const done = step === 'done';
  const bounced = verdict === 'deny' && reached(step, 'bounce');

  const stages: [string, boolean, boolean][] = [
    ['your agent asks', true, reached(step, 'travel')],
    ['heel checks', reached(step, 'travel'), checked],
    ['you approve', asks && reached(step, 'check'), approved],
    [LAST_STAGE[verdict], ran || bounced, done],
  ];

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover only pauses the animation.
    <div
      className="w-full"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {/* intent and the step tabs share a row on wide screens, to keep the hero on one screen */}
      <div className="mb-4 flex flex-col items-center justify-center gap-3 md:flex-row md:gap-8">
        <div className="flex max-w-xl items-start gap-3 text-left">
          <span className="mt-0.5 shrink-0 rounded-md border border-black/10 bg-white px-2 py-0.5 font-mono text-[11px] text-neutral-500 dark:border-white/15 dark:bg-white/5">
            your intent
          </span>
          <p className="text-sm leading-relaxed sm:text-base">“{INTENT}”</p>
        </div>
        <div role="tablist" aria-label="what heel does with a call" className="flex shrink-0 justify-center gap-2">
          {SCENARIOS.map((s, i) => (
            <button
              key={s.verdict}
              type="button"
              role="tab"
              aria-selected={i === index}
              onClick={() => {
                setIndex(i);
                setStepIndex(0);
              }}
              className={`rounded-md border px-2.5 py-1 font-mono text-xs font-medium transition-colors ${tabLook(i === index, s.verdict)}`}
            >
              {s.tab}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-2xl border border-black/10 bg-white/60 p-4 shadow-[0_24px_60px_-32px_rgba(0,0,0,0.35)] sm:p-5 dark:border-white/10 dark:bg-white/[0.03]">
        <div className="grid grid-cols-1 items-start gap-y-3 md:grid-cols-[minmax(0,1fr)_104px_minmax(0,1.1fr)_104px_minmax(0,1fr)] md:gap-y-0">
          {/* the agent */}
          <AgentCard scenario={scenario} bounced={bounced} />

          <div className="md:hidden">
            <Wire
              label={scenario.call}
              moving={step === 'travel' || step === 'bounce'}
              back={step === 'bounce'}
              tone={wireTone(step)}
              vertical
            />
          </div>
          <div className="hidden md:block md:self-start md:pt-[60px]">
            <Wire label={scenario.call} moving={step === 'travel' || step === 'bounce'} back={step === 'bounce'} tone={wireTone(step)} />
          </div>

          {/* heel */}
          <div className="flex flex-col">
            <HeelCard scenario={scenario} step={step} checked={checked} />

            {/* the phone: it buzzes only when a rule asks */}
            <Phone asks={asks} phoneOn={phoneOn} approved={approved} step={step} />
          </div>

          <div className="md:hidden">
            <Wire label={scenario.call} moving={step === 'run'} back={false} tone="green" vertical />
          </div>
          <div className="hidden md:block md:self-start md:pt-[60px]">
            <Wire label={scenario.call} moving={step === 'run'} back={false} tone="green" />
          </div>

          {/* the account */}
          <AccountCard scenario={scenario} checked={checked} settled={done || (ran && step !== 'run')} />
        </div>

        {/* where we are */}
        <ol className="mt-4 grid grid-cols-4 gap-2" aria-label="steps">
          {stages.map(([label, on, full]) => (
            <li key={label} className={`transition-opacity duration-300 ${stageOpacity(on)}`}>
              <div className="h-1 overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/10">
                <div
                  className={`h-full w-full origin-left rounded-full transition-transform duration-700 ease-out ${barColor(label)}`}
                  // scaleX, not width: a transform animates on the GPU, with no layout per frame
                  style={{ transform: `scaleX(${fill(on, full)})` }}
                />
              </div>
              <span className="mt-1.5 block text-center font-mono text-[10px] text-neutral-500 sm:text-[11px]">
                {label}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
