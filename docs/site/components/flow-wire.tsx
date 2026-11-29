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
  tone: 'neutral' | 'red' | 'green';
  vertical?: boolean;
}) {
  const color =
    tone === 'red'
      ? 'bg-red-500 ring-red-500/20'
      : tone === 'green'
        ? 'bg-emerald-500 ring-emerald-500/20'
        : 'bg-neutral-900 ring-neutral-900/15 dark:bg-white dark:ring-white/20';
  return (
    <div aria-hidden className={`relative z-0 ${vertical ? 'mx-auto h-10 w-px' : 'h-px w-full'}`}>
      <div
        className={`absolute inset-0 border-dashed border-black/20 dark:border-white/25 ${
          vertical ? 'border-l' : 'border-t'
        }`}
      />
      {moving ? (
        // A track as long as the wire, moved with transform (composited, no layout per
        // frame); the pill sits at the track's start, centred on it.
        <span
          key={`${label}-${back}`}
          className={`absolute inset-0 ${vertical ? 'heel-travel-y' : 'heel-travel-x'}`}
          style={{ animationDirection: back ? 'reverse' : 'normal' }}
        >
          <span
            title={label}
            className={`absolute size-2.5 rounded-full ring-4 ${color} ${
              vertical
                ? 'top-0 left-1/2 -translate-x-1/2 -translate-y-1/2'
                : 'top-1/2 left-0 -translate-x-1/2 -translate-y-1/2'
            }`}
          />
        </span>
      ) : null}
    </div>
  );
}
