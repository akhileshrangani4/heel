import { Fragment } from 'react';

/** The home page's two code windows: the rules file beside the rules demo, and the quick start. */

type Tone = 'allow' | 'deny' | 'ask' | 'paused' | 'ok';

const RULES = `# what this agent is for:
# catching up on your inbox and replying to people
rules:
  # reading email is allowed
  - match: { kind: read }
    then: allow

  # deleting over 20 emails is blocked
  - match:
      action: email.remove
      items: { over: 20, per: run }
    then: deny

  # sending email asks you
  - match: { action: email.send }
    then: ask

  # anything else is blocked: no rule matched`;

/** The quick start's commands, in order (docs/quickstart.md). */
const QUICKSTART: ['#' | '$', string][] = [
  ['#', '# 1 · install and set up'],
  ['$', 'npm install -g useheel'],
  ['$', 'heel init'],
  ['#', '# 2 · start it, and make your passkey'],
  ['$', 'heel start'],
  ['$', 'heel user enroll owner'],
  ['#', '# 3 · connect an account, then your agent'],
  ['$', 'gh auth token | heel connect github --as github --credential-stdin'],
  ['$', 'heel agent add my-agent'],
];

const tone: Record<Tone, string> = {
  allow: 'text-emerald-400',
  ok: 'text-emerald-400',
  deny: 'text-red-400',
  ask: 'text-amber-300',
  paused: 'text-indigo-300',
};

/** A comment in the quick start is dim and set apart from the commands above it. */
const QUICKSTART_LINE: Record<'#' | '$', string> = { '#': 'mt-2 text-white/35 first:mt-0', $: '' };

function Window({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl border border-black/10 bg-[#141414] text-[#e8e8e6] shadow-[0_24px_60px_-28px_rgba(0,0,0,0.45)] dark:border-white/10">
      <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-3">
        <span className="size-3 rounded-full bg-[#ff5f57]" />
        <span className="size-3 rounded-full bg-[#febc2e]" />
        <span className="size-3 rounded-full bg-[#28c840]" />
        <span className="ml-3 truncate font-mono text-xs text-white/40">{title}</span>
      </div>
      {children}
    </div>
  );
}

/** A comment in the rules file is dim. */
function rulesLineLook(line: string): string {
  if (line.trim().startsWith('#')) return 'text-white/35';
  return '';
}

/** A `then:` line shows its verdict in that verdict's colour. */
function rulesLineText(line: string) {
  const verdict = /then: (allow|deny|ask)/.exec(line);
  if (!verdict) return line || ' ';
  return (
    <>
      {line.slice(0, verdict.index + 6)}
      <span className={tone[verdict[1] as Tone]}>{verdict[1]}</span>
    </>
  );
}

export function RulesFile() {
  return (
    <Window title="rules/owner.yaml">
      <pre className="overflow-x-auto px-5 py-5 font-mono text-[12.5px] leading-[1.7] sm:px-6">
        {RULES.split('\n').map((line, i) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: static lines
            key={i}
            className={`block ${rulesLineLook(line)}`}
          >
            {rulesLineText(line)}
          </span>
        ))}
      </pre>
    </Window>
  );
}

/** A command starts with its prompt. */
function prompt(kind: '#' | '$') {
  if (kind === '#') return null;
  return <span className="text-white/35">$ </span>;
}

/** Words are joined by a space, so a long command wraps between them. */
function spaceBefore(i: number) {
  if (i === 0) return null;
  return ' ';
}

export function QuickStart() {
  return (
    <Window title="or by hand: the quick start">
      <pre className="overflow-x-auto px-4 py-4 font-mono text-[12px] leading-[1.7] whitespace-pre-wrap sm:px-6 sm:py-5 sm:text-[12.5px] sm:leading-[1.8] sm:whitespace-pre">
        {QUICKSTART.map(([kind, line]) => (
          <span key={line} className={`block pl-[2ch] -indent-[2ch] sm:pl-0 sm:indent-0 ${QUICKSTART_LINE[kind]}`}>
            {prompt(kind)}
            {/* on a phone a long command wraps between words, never inside a flag */}
            {line.split(' ').map((word, i) => (
              <Fragment key={i}>
                {spaceBefore(i)}
                <span className="whitespace-nowrap">{word}</span>
              </Fragment>
            ))}
          </span>
        ))}
      </pre>
    </Window>
  );
}
