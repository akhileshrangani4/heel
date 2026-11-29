type Tone = 'neutral' | 'red' | 'green';

const COLOR: Record<Tone, string> = {
  neutral: 'bg-neutral-900 ring-neutral-900/15 dark:bg-white dark:ring-white/20',
  red: 'bg-red-500 ring-red-500/20',
  green: 'bg-emerald-500 ring-emerald-500/20',
};

/** What differs between a wire across the row and one down the column. */
const AXIS = {
  across: {
    wire: 'h-px w-full',
    line: 'border-t',
    travel: 'heel-travel-x',
    pill: 'top-1/2 left-0 -translate-x-1/2 -translate-y-1/2',
  },
  down: {
    wire: 'mx-auto h-10 w-px',
    line: 'border-l',
    travel: 'heel-travel-y',
    pill: 'top-0 left-1/2 -translate-x-1/2 -translate-y-1/2',
  },
};

function axis(vertical: boolean) {
  if (vertical) return AXIS.down;
  return AXIS.across;
}

/** A call bouncing back runs the travel animation in reverse. */
function direction(back: boolean) {
  if (back) return 'reverse';
  return 'normal';
}

/** A dashed line between two cards; the call travels along it while `moving`. */
export function Wire({
  label,
  moving,
  back,
  tone,
  vertical = false,
}: {
  label: string;
  moving: boolean;
  back: boolean;
  tone: Tone;
  vertical?: boolean;
}) {
  const { wire, line, travel, pill } = axis(vertical);
  return (
    <div aria-hidden className={`relative z-0 ${wire}`}>
      <div className={`absolute inset-0 border-dashed border-black/20 dark:border-white/25 ${line}`} />
      {moving && (
        // A track as long as the wire, moved with transform (composited, no layout per
        // frame); the pill sits at the track's start, centred on it.
        <span
          key={`${label}-${back}`}
          className={`absolute inset-0 ${travel}`}
          style={{ animationDirection: direction(back) }}
        >
          <span title={label} className={`absolute size-2.5 rounded-full ring-4 ${COLOR[tone]} ${pill}`} />
        </span>
      )}
    </div>
  );
}
