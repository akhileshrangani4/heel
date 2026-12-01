/**
 * There is one allow button per scope and length (approval-request.ts,
 * `allowButtons`); this shows the one matching the chosen radios, so the
 * only button on screen says what it does.
 */
const ALLOW_BUTTON_CSS = ["exact_call", "rule", "run"]
  .flatMap((scope) =>
    ["1h", "1d", "7d", "30d"].map(
      (length) =>
        `.ap-split:has(input[type="radio"][name="scope"][value="${scope}"]:checked):has(input[type="radio"][name="duration"][value="${length}"]:checked) .ap-allow-btn[data-scope="${scope}"][data-duration="${length}"]{display:flex}`,
    ),
  )
  .join("\n");

/**
 * Styles for the Approvals list and the three approval pages (calls,
 * connection requests, rule changes), appended to the shared stylesheet in
 * theme.ts. This file is the only place these classes are styled.
 */
export const APPROVALS_CSS = `
.req-section{margin:1.25rem 0 0}
.req-section-title{display:flex;align-items:center;gap:.5rem;font-size:.95rem;font-weight:600;margin:0 0 .5rem;color:var(--text)}
.req-section-count{display:inline-block;min-width:1.4rem;padding:0 .45rem;border-radius:999px;background:var(--surface);box-shadow:inset 0 0 0 1px var(--line);color:var(--muted);font-size:.75rem;line-height:1.4rem;text-align:center}
.req-group{list-style:none;margin:0 0 .5rem;padding:0;border:1px solid var(--line);border-radius:14px;background:var(--bg);overflow:hidden;box-shadow:0 1px 2px rgb(0 0 0 / .04)}
.req-group > .req + .req{border-top:1px solid var(--line)}
.req-row,.req-card{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;align-items:center;gap:.25rem 1rem;padding:.85rem 1rem;color:var(--text);text-decoration:none;transition:background-color .15s}
.req-row:hover,.req-row:focus-visible,.req-card:hover{background:color-mix(in srgb,var(--surface) 60%,transparent)}
.req-row:focus-visible{outline-offset:-3px}
/* A request or rule-change card is one click target: its title link stretches over the row. */
.req-card{grid-template-columns:auto minmax(0,1fr) auto;position:relative;cursor:pointer}
.req-card .req-link{color:inherit;text-decoration:none}
.req-card .req-link::after{content:"";position:absolute;inset:0}
.req-card .req-link:focus-visible{outline:none}
.req-card:has(.req-link:focus-visible){outline:2px solid var(--focus);outline-offset:-2px;border-radius:12px}
.req-card :is(a,button,summary,input):not(.req-link){position:relative;z-index:1}
.req-group > .req-card:first-child{border-top-left-radius:14px;border-top-right-radius:14px}
.req-group > .req-card:last-child{border-bottom-left-radius:14px;border-bottom-right-radius:14px}
.req-icon-rules{display:inline-grid;place-items:center;width:2.25rem;height:2.25rem;border-radius:10px;background:var(--surface);color:var(--muted)}
.req-icon-rules svg{width:1.1rem;height:1.1rem}
.req-body{min-width:0;display:flex;flex-direction:column}
.req .ap-meta{display:flex;flex-wrap:wrap;align-items:center;gap:.1rem .6rem;font-size:.85rem;line-height:1.5}
.req .ap-meta > *{margin:0;min-width:0;overflow-wrap:anywhere}
.req .ap-meta > .req-foot{white-space:normal;overflow-wrap:anywhere}
.req-row .req-title{margin:0}
.req-row .req-title + .ap-meta{margin-top:.2rem}
.req-soon{color:var(--warn);font-weight:600}
.req .ap-meta .badge{margin:0}
.req-title{display:block;font-size:1.02rem;line-height:1.4;margin:.2rem 0 0;font-weight:600;overflow-wrap:anywhere}
.req-title mark{background:var(--surface);color:inherit;border-radius:8px;padding:0 .35rem;box-shadow:inset 0 0 0 1px var(--line)}
.req-reason{display:block;margin:.35rem 0 0;padding-left:.75rem;border-left:2px solid var(--line);font-size:.9rem;overflow-wrap:anywhere}
.req-foot{display:block;margin:.3rem 0 0;font-size:.82rem;overflow-wrap:anywhere}
.req .ap-meta > .req-foot{margin:0}
.req-review{opacity:0;font-size:.82rem;font-weight:500;padding:.3rem .75rem;border-radius:8px;border:1px solid var(--line);background:var(--bg);white-space:nowrap;transition:opacity .15s}
.req-row:hover .req-review,.req-row:focus-visible .req-review{opacity:1}
.req-icon{display:inline-flex;flex:none}
.req-go{display:inline-flex;color:var(--muted)}
.req-go svg{width:1.1rem;height:1.1rem}
.req-section:not(:first-of-type) .req-row{opacity:.92}
@media (max-width:36rem){
  .req-row,.req-card{grid-template-columns:auto minmax(0,1fr) auto;align-items:start;padding:.8rem .85rem;gap:.25rem .75rem}
  .req-review{display:none}
  .req-go{align-self:center}
  .req-icon .svc-logo{width:2rem;height:2rem}
}
@media (prefers-reduced-motion:reduce){.req-row,.req-card{transition:none}}
.req-empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:.3rem;padding:3.5rem 1rem}
.req-empty p{margin:0}
.req-empty-icon{display:inline-grid;place-items:center;width:2.75rem;height:2.75rem;border-radius:999px;background:var(--ok-bg);color:var(--ok);margin-bottom:.4rem}
.req-empty-icon svg{width:1.4rem;height:1.4rem}
.req-empty-title{font-weight:600;font-size:1.05rem}

/* The approval shell (approval-shell.ts): one layout for calls, connections and rule changes. */
.ap{max-width:76rem;container-type:inline-size;container-name:ap}
.ap-crumbs{display:flex;align-items:center;gap:.5rem;margin:0 0 .6rem;font-size:.88rem}
.ap-crumbs a{display:inline-flex;align-items:center;gap:.3rem;color:var(--muted);text-decoration:none;border-radius:6px}
.ap-crumbs a:hover{color:var(--text)}
.ap-crumbs a svg{width:.95rem;height:.95rem}
.ap-crumbs [aria-current="page"]{color:var(--text);font-weight:500}
.ap-layout{display:grid;grid-template-columns:minmax(0,1fr) 20rem;grid-template-areas:"title side" "main side";gap:.85rem 1.25rem;align-items:start}
.ap-head{grid-area:title;min-width:0}
.ap-title{font-size:1.25rem;line-height:1.45;margin:0;letter-spacing:-.02em;font-weight:600;overflow-wrap:anywhere}
.ap-title mark{background:var(--surface);color:inherit;border-radius:6px;padding:0 .3rem;box-shadow:inset 0 0 0 1px var(--line)}
.ap-why{margin:.35rem 0 0;color:var(--muted);font-size:.95rem;overflow-wrap:anywhere}
.ap-main{grid-area:main;min-width:0;padding:1.1rem 1.4rem 1.3rem;border:1px solid var(--line);border-radius:14px;background:var(--bg);box-shadow:0 1px 2px rgb(0 0 0 / .04)}
.ap-side{grid-area:side;min-width:0;position:sticky;top:1.25rem;max-height:calc(100dvh - 2.5rem);overflow:auto;padding:1rem 1.1rem;border:1px solid var(--line);border-radius:14px;background:var(--bg);box-shadow:0 1px 2px rgb(0 0 0 / .04)}
.ap-status{display:flex;flex-wrap:wrap;align-items:center;gap:.25rem .5rem;margin:0;font-size:.82rem}
.ap-drafted{margin:.7rem 0 0;font-size:.85rem}
.ap-side .ap-state,.ap-side .notice{margin:.75rem 0 0;font-size:.85rem}
.ap-decide{margin:.8rem 0 0;padding:0;border:0;background:none;box-shadow:none}
.ap-decide .ap-state{margin:0 0 .75rem}
.ap-next-action{margin:.8rem 0 0}
.ap-next-action .btn{width:100%}
.ap-next-action form{margin:0}
.ap-sent{margin:.8rem 0 0;font-size:.82rem;line-height:1.5}
.ap-sent p{margin:0}
.ap-sent p + p{margin-top:.2rem}

/* ── Shared action bar (.ap-bar), rendered by actionBar() in approval-shell.ts ──
   Every approval page uses it: no on the left, yes on the right, side by side at
   every width. Slots: .ap-bar-yes, .ap-bar-no; note: .ap-bar-note. On phones,
   .ap[data-dock="pinned"] .ap-bar[data-dock] pins it to the bottom in place of the tab bar. */
.ap-bar{display:flex;flex-wrap:wrap;gap:.6rem .6rem}
.ap-bar > span{display:flex;flex:1 1 0;min-width:0}
.ap-bar-no{order:1}
.ap-bar-yes{order:2}
.ap-bar form{display:flex;flex:1;margin:0;min-width:0}
/* min and max pin the height: shadcn's h-9 sits in a later layer and would win over height alone. */
.ap-bar .btn{width:100%;flex:1;min-width:0;height:2.5rem;min-height:2.5rem;max-height:2.5rem;white-space:nowrap;overflow:hidden}
/* The bar's status: always holds one line (even empty), so progress never moves the buttons.
   An error wraps in full, never cut: the owner needs all of it to fix the problem. */
.ap-bar .ap-bar-status,.ap-bar .ap-bar-status:empty{display:block;order:3;flex:1 0 100%;min-height:1.2rem;margin:-.25rem 0 0;font-size:.8rem;line-height:1.2rem;text-align:center;color:var(--muted);overflow-wrap:anywhere}
.ap-bar .ap-bar-status[data-tone="error"]{color:var(--danger)}
.ap-bar .ap-bar-status[data-tone="ok"]{color:var(--ok)}
.ap-bar [data-heel-ceremony="deny"]{background:var(--bg)}
.ap-bar-note{margin:.45rem 0 0;font-size:.8rem;text-align:center}
@media (max-width:55.99rem){
  /* Pinned: the bar takes the tab bar's place at the bottom of a phone screen while a decision is open. */
  .ap[data-dock="pinned"] .ap-bar[data-dock]{position:fixed;left:0;right:0;bottom:0;z-index:31;padding:.75rem max(.75rem,var(--safe-r)) calc(.75rem + var(--safe-b)) max(.75rem,var(--safe-l));background:color-mix(in srgb,var(--bg) 94%,transparent);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border-top:1px solid var(--line);box-shadow:0 -10px 30px -18px rgb(0 0 0 / .35)}
  .ap[data-dock="pinned"] .ap-bar[data-dock] .btn{height:2.75rem;min-height:2.75rem;max-height:2.75rem}
  body.app:has(.ap[data-dock="pinned"] .ap-bar[data-dock]) > .site nav{display:none}
  /* With the bar pinned, a side panel holding nothing else needs no card. */
  .ap[data-dock="pinned"] .ap-side:not(:has(input,.notice,.ap-warn,.ap-status,.ap-state,.ap-risk,.reason,details)){padding:0;border:0;background:none;box-shadow:none}
  body.app:has(.ap[data-dock="pinned"] .ap-bar[data-dock]){padding-bottom:calc(6.5rem + var(--safe-b))}
  body:has(.ap[data-dock="pinned"] .ap-bar[data-dock]) #heel-ceremony-status:not(:empty){bottom:calc(7rem + var(--safe-b))}
}

/* Code chips: names, URLs and ids wrap anywhere, never cut; a copy button beside them. */
.ap-code{display:inline;overflow-wrap:anywhere;word-break:break-word}
.ap-code code{background:var(--surface);border-radius:6px;padding:.05rem .35rem;box-shadow:inset 0 0 0 1px var(--line);font-size:.88em;overflow-wrap:anywhere;word-break:break-all;-webkit-box-decoration-break:clone;box-decoration-break:clone}
.ap-copy{margin-left:.25rem;vertical-align:baseline;color:var(--muted)}
.ap-title .ap-code code{font-size:.85em;font-weight:600}
.ap-server{margin:.75rem 0 0;font-size:.88rem}
.ap-server p{margin:.25rem 0 0}
.ap-server-label{font-weight:600}
.ap-key-field{margin:0 0 .75rem;padding:0;border:0}
.ap-key-field label{display:block;font-weight:600;font-size:.88rem;margin:0 0 .3rem}
.ap-key-field input{display:block;width:100%;min-width:0;height:2.5rem;padding:0 .7rem;border:1px solid var(--border);border-radius:8px;background:var(--bg)}
.ap-key-field p{margin:.35rem 0 0;font-size:.82rem}
/* The key's label with its "Where do I get this key?" fold on the same line. */
.ap-key-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:.15rem .75rem;margin:0 0 .3rem}
.ap-key-head label{margin:0}
.ap-key-head > details > summary{color:var(--muted);font-size:.82rem;justify-content:flex-start;gap:.3rem}
.ap-key-head > details[open]{flex-basis:100%}
.ap-key-head > details[open] > summary{color:var(--text)}
.ap-key-head .ap-fold-body p{margin:.25rem 0 0;overflow-wrap:anywhere}
/* Technical: the one fold inside Details. */
.ap-tech{margin-top:.6rem;border-top:1px solid var(--line);padding-top:.25rem}
.ap-tech > summary{padding:.3rem 0;color:var(--muted);font-size:.82rem;justify-content:flex-start;gap:.3rem}
.ap-tech pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:.78rem}
.ap-tech .diff li{font-size:.78rem}
.ap summary:focus-visible{outline-offset:2px;border-radius:6px}
.ap-head .ap-quote{margin:.4rem 0 0}
/* The agent's own words: quiet and quoted, never cut by CSS (I-57). */
.ap .ap-quote{margin:.6rem 0 0;padding:.1rem 0 .1rem .7rem;border-left:3px solid var(--border);font-size:.92rem;line-height:1.5;overflow-wrap:anywhere}
.ap .ap-quote figcaption{display:block;margin:0 0 .1rem;color:var(--muted);font-size:.78rem;font-weight:500}
.ap .ap-quote blockquote{display:block;margin:0;color:var(--text)}
/* A short value cut in the middle (shorten()): one line, never wrapped. */
.ap-short{background:var(--surface);border-radius:6px;padding:.05rem .35rem;box-shadow:inset 0 0 0 1px var(--line);font-size:.85em;white-space:nowrap}
/* One security line, marked. */
.ap-warn{display:flex;align-items:center;gap:.45rem;margin:.6rem 0 0;padding:.4rem .65rem;border-radius:8px;background:var(--warn-bg);font-size:.85rem;font-weight:500;overflow-wrap:anywhere}
.ap-warn::before{content:"!";flex:none;display:inline-grid;place-items:center;width:1.05rem;height:1.05rem;border-radius:999px;background:var(--warn);color:var(--bg);font-size:.72rem;font-weight:700}
.ap-facts-list{font-size:.82rem;gap:.25rem .75rem}

/* Folds */
.ap details > summary{display:flex;align-items:center;justify-content:space-between;gap:.75rem;list-style:none;cursor:pointer}
.ap details > summary::-webkit-details-marker{display:none}
.ap details > summary .fold-label{flex:1;min-width:0}
.ap .chev{flex:none;display:inline-flex;color:var(--muted);transition:transform .2s}
.ap .chev svg{width:1rem;height:1rem}
.ap details[open] > summary .chev{transform:rotate(180deg)}
/* Folds without a drawn chevron get one in CSS, so every fold reads as one. */
.ap details > summary:not(:has(.chev),.ap-split-toggle)::after{content:"";flex:none;width:.4rem;height:.4rem;margin:0 .2rem .2rem;border-right:1.5px solid var(--muted);border-bottom:1.5px solid var(--muted);transform:rotate(45deg);transition:transform .2s}
.ap details[open] > summary:not(:has(.chev),.ap-split-toggle)::after{transform:rotate(225deg);margin-bottom:-.1rem}
.ap-hint > summary,.ap-folds > details > summary{justify-content:flex-start;gap:.35rem}
@media (prefers-reduced-motion:reduce){.ap .chev{transition:none}}
.ap-folds{display:flex;flex-wrap:wrap;align-items:flex-start;gap:0 1.25rem;margin-top:.55rem}
.ap-folds > details{flex:0 0 auto;min-width:0}
.ap-folds > details[open]{flex:1 1 100%;order:2}
.ap-folds > details > summary{justify-content:flex-start;gap:.25rem;padding:.35rem 0;color:var(--muted);font-size:.84rem;font-weight:500}
.ap-folds > details > summary:hover,.ap-folds > details[open] > summary{color:var(--text)}
.ap-folds > details > summary .fold-label{flex:none}
.ap-more{margin:0;border:0}
.ap-fold-body{padding:.35rem 0 .5rem;font-size:.85rem;min-width:0}
.ap-fold-body fieldset{margin:.25rem 0 0}
.ap-agent{font-weight:600;color:var(--text)}

/* Rule changes */
.ap-main-title{font-size:1rem;margin:0 0 .5rem}
.ap-main-title ~ .ap-main-title{margin-top:1.25rem}
.ap-items{list-style:none;margin:0;padding:0;display:grid;gap:.75rem}
.ap-items > li{padding:.75rem 0 0;border-top:1px solid var(--line);min-width:0;overflow-wrap:anywhere}
.ap-items > li:first-child{border-top:0;padding-top:0}
.ap-items pre{white-space:pre-wrap;overflow-wrap:anywhere}
.ap-items .rule-words{margin:0;font-weight:500}
.ap-items .rule-pos{color:var(--muted);font-weight:600;font-variant-numeric:tabular-nums}
.ap-items .badge{margin:.35rem 0 0}
.ap-with-rules{margin:0 0 1.25rem}
.ap-with-rules .ap-note + .ap-items{margin-top:.6rem}
.ap-diff{margin-top:1rem;border-top:1px solid var(--line);padding-top:.5rem}
.ap-diff > summary{padding:.35rem 0;font-weight:600;font-size:.88rem}

/* What the agent could do with a new account */
.cov-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:.25rem 1rem}
.cov-head h2{font-size:1rem;margin:0}
.cov-head a{font-size:.88rem;font-weight:500}
.cov-summary{margin:0;font-weight:600;overflow-wrap:anywhere}
.cov-more{margin:0}
.cov-more > summary{padding:.2rem 0;color:var(--text);justify-content:flex-start;gap:.4rem}
.cov-more > summary .fold-label{flex:0 1 auto}
.cov-change{margin:.6rem 0 0;font-size:.86rem}
.cov-scope{margin:.2rem 0 0;font-size:.85rem}
.cov-groups{display:grid;gap:.6rem;margin:.9rem 0 0}
.cov-group{padding:.7rem .85rem;border:1px solid var(--line);border-radius:10px;min-width:0}
.cov-group-head{display:flex;align-items:center;gap:.5rem;margin:0;font-size:.9rem}
.cov-count{color:var(--muted);font-weight:600;font-size:.85rem}
.cov-names{list-style:none;margin:.45rem 0 0;padding:0;display:flex;flex-wrap:wrap;gap:.3rem .35rem}
.cov-action{display:inline-flex;flex-wrap:wrap;align-items:baseline;gap:.3rem;padding:.12rem .5rem;border-radius:6px;background:var(--surface);font-size:.85rem;max-width:100%;overflow-wrap:anywhere}
.cov-action[data-risk]{background:var(--warn-bg);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--warn) 40%,transparent)}
.cov-risk{color:var(--warn);font-size:.78rem;font-weight:600}
.cov-list{list-style:none;margin:.9rem 0 0;padding:0;border:1px solid var(--line);border-radius:10px}
.cov-row{display:flex;align-items:center;justify-content:space-between;gap:.75rem;padding:.45rem .75rem;font-size:.88rem;min-width:0}
.cov-row + .cov-row{border-top:1px solid var(--line)}
.cov-row-name{min-width:0;overflow-wrap:anywhere}
.cov-row .badge{flex:none}
.cov-fold{margin-top:.75rem;border-top:1px solid var(--line);padding-top:.25rem}
.cov-fold > summary{padding:.4rem 0;font-weight:500;font-size:.86rem;color:var(--muted)}
.cov-fold[open] > summary{color:var(--text)}
.cov-all{margin:.25rem 0 0;display:grid;gap:.5rem;font-size:.85rem}
.cov-all > div{min-width:0}
.cov-all dt{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem;font-weight:500}
.cov-all dt .mono{overflow-wrap:anywhere}
.cov-all dd{margin:.1rem 0 0;color:var(--muted)}
.cov-rules{list-style:none;margin:.25rem 0 .25rem;padding:0;display:grid;gap:.3rem;font-size:.85rem}
.cov-rules li{overflow-wrap:anywhere}

@container ap (max-width:52rem){
  .ap-layout{grid-template-columns:minmax(0,1fr);grid-template-areas:"title" "side" "main";gap:.65rem}
  /* A rule change: read the rule before the buttons. */
  .ap[data-kind="rules"] .ap-layout{grid-template-areas:"title" "main" "side"}
  .ap-title{font-size:1.08rem;line-height:1.45}
  .ap-title mark{padding:0 .2rem}
  .ap-side{position:static;max-height:none;overflow:visible;padding:.85rem .95rem}
  .ap-main{padding:.9rem 1rem 1rem}
}
@media (max-width:36rem){
  main:has(.ap){padding:1rem .75rem}
}

/* ── Call approval page (approval-request.ts), through the shell ──
   One column and no side panel: who asks, the one sentence, the agent's words, one
   note, the content, then the bar. A decided call's title is one word (.ap-outcome),
   with what was asked as its one line. Top-level folds share one name, so one is open
   at a time; the approve menu opens upward, over the page. Rules that would also match
   the other approval pages are scoped to .ap[data-kind="call"]. */
.ap[data-kind="call"]{max-width:42rem;margin:0 auto}
.ap[data-kind="call"] .ap-layout{grid-template-columns:minmax(0,1fr);grid-template-areas:"title" "main";gap:0}
.ap[data-kind="call"] .ap-main{padding:0;border:0;border-radius:0;background:none;box-shadow:none}
.ap-who{display:flex;align-items:center;gap:.5rem;font-size:.9rem;min-width:0}
.ap-avatar{flex:none;display:inline-grid;place-items:center;width:1.5rem;height:1.5rem;border-radius:999px;font-size:.75rem;font-weight:700;color:hsl(var(--hue) 60% 36%);background:hsl(var(--hue) 70% 50% / .16)}
:root[data-theme="dark"] .ap-avatar{color:hsl(var(--hue) 70% 74%)}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .ap-avatar{color:hsl(var(--hue) 70% 74%)}}
.ap-who .ap-agent{font-weight:600;color:var(--text);overflow-wrap:anywhere;min-width:0}
.ap-soon{margin-left:auto;color:var(--warn);font-size:.82rem;font-weight:500;white-space:nowrap}
.ap[data-kind="call"] .ap-title{font-size:1.35rem;line-height:1.3;margin:.4rem 0 0;letter-spacing:-.02em;font-weight:650;overflow-wrap:anywhere}
.ap[data-kind="call"] .ap-title:has(.ap-outcome){font-size:1.75rem;line-height:1.15;margin:.25rem 0 .75rem}
.ap[data-kind="call"] .ap-why{margin:0;font-size:1rem;line-height:1.3;font-weight:600;color:var(--text)}
.ap[data-kind="call"] .notice{margin:.75rem 0 0}
.ap .ap-says{margin:.9rem 0 0;padding:.55rem .85rem;border:0;border-left:3px solid color-mix(in srgb,var(--muted) 45%,transparent);background:var(--surface);border-radius:0 10px 10px 0}
.ap-says figcaption{display:flex;align-items:center;gap:.4rem;font-size:.78rem;color:var(--muted);margin:0 0 .15rem}
.ap-unchecked{font-size:.7rem;padding:0 .45rem;border-radius:999px;box-shadow:inset 0 0 0 1px var(--line)}
.ap-says blockquote{margin:0;font-size:.95rem;line-height:1.5;overflow-wrap:anywhere}
.ap-taskrow{display:flex;align-items:center;gap:.45rem;margin:.75rem 0 0;font-size:.86rem;color:var(--muted)}
.ap-taskrow-icon{display:inline-flex}
.ap-taskrow-icon svg{width:1rem;height:1rem}
.ap-taskrow a{margin-left:auto;color:var(--text);font-weight:500;border-radius:6px}
.ap-risk{display:flex;gap:.55rem;align-items:flex-start;margin:.75rem 0 0;padding:.55rem .8rem;border-radius:10px;background:var(--warn-bg);font-size:.9rem;overflow-wrap:anywhere}
.ap-risk-icon{flex:none;display:inline-flex;color:var(--warn);margin-top:.15rem}
.ap-risk-icon svg{width:1rem;height:1rem}
.ap-risk-word{color:var(--warn);font-weight:700}
.ap-check-hints{list-style:none;margin:.5rem 0 0;padding:0;display:grid;gap:.3rem;font-size:.86rem}
.ap-check-hints li{display:flex;align-items:baseline;gap:.45rem}
.ap-content,.ap-task{margin:.9rem 0 0;padding:.85rem 1rem;border:1px solid var(--line);border-radius:14px;background:var(--bg);box-shadow:0 1px 2px rgb(0 0 0 / .04);min-width:0}
.ap-content-title{font-size:.78rem;font-weight:600;color:var(--muted);margin:0 0 .35rem}
.ap-row{display:grid;grid-template-columns:4.25rem minmax(0,1fr);gap:.6rem;padding:.2rem 0;align-items:baseline;font-size:.93rem}
.ap-key{color:var(--muted);font-size:.85rem;overflow-wrap:anywhere}
.ap-val{min-width:0;overflow-wrap:anywhere}
.ap-none{margin:.15rem 0 0 4.85rem;color:var(--muted);font-size:.85rem}
.ap-email[data-layout="mail"] .ap-subject{display:block;margin:.55rem 0 0;padding:.55rem 0 0;border-top:1px solid var(--line)}
.ap-email[data-layout="mail"] .ap-subject .ap-key{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.ap-email[data-layout="mail"] .ap-subject strong{font-size:1.02rem}
.ap-email[data-layout="rows"] .ap-row{grid-template-columns:1fr;gap:.05rem;padding:.45rem 0;border-top:1px solid var(--line)}
.ap-email[data-layout="rows"] .ap-row:first-of-type{border-top:0}
.ap-email[data-layout="rows"] .ap-none{margin:0;padding:.45rem 0;border-top:1px solid var(--line)}
.ap-email[data-layout="rows"] .ap-mail{margin-top:.3rem;padding:.6rem .75rem;border:1px solid var(--line);border-radius:10px}
.ap-mail{margin:.4rem 0 0}
.ap-mail pre.body{margin:0;padding:0;border:0;background:none;font-family:inherit;font-size:.93rem;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere}
.ap-domains,.ap-addresses{list-style:none;margin:0;padding:0;display:grid;gap:.2rem}
.ap-addresses{margin-top:.3rem;font-size:.9rem}
.ap-chip{overflow-wrap:anywhere}
.ap-chip.is-outside{text-decoration:underline;text-decoration-color:var(--warn);text-underline-offset:3px}
.ap-outside{color:var(--warn);font-size:.75rem;font-weight:600}
.ap-files{list-style:none;margin:.6rem 0 0;padding:0;display:flex;flex-wrap:wrap;gap:.4rem}
.ap-file{display:inline-flex;align-items:center;gap:.4rem;padding:.3rem .6rem;border:1px solid var(--line);border-radius:8px;background:var(--surface);font-size:.85rem;max-width:100%;overflow-wrap:anywhere}
.ap-file-icon{flex:none;display:inline-flex;color:var(--muted)}
.ap-file-icon svg{width:.9rem;height:.9rem}
.ap-args-view pre.body{font-size:.85rem;padding:.5rem .65rem}
.ap-note{margin:.35rem 0 0;font-size:.82rem;color:var(--muted)}
.ap-sha{word-break:break-all}
.ap-steps{list-style:none;margin:0;padding:0;display:grid;gap:.3rem;font-size:.9rem;counter-reset:step}
.ap-steps li{display:flex;gap:.5rem;align-items:baseline;counter-increment:step}
.ap-steps li::before{content:counter(step);flex:none;width:1.25rem;height:1.25rem;display:inline-grid;place-items:center;border-radius:999px;background:var(--surface);font-size:.72rem;color:var(--muted)}
.ap-steps li.is-now{font-weight:600}
.ap-step-done{margin-left:auto;color:var(--muted);font-size:.8rem;font-weight:400;white-space:nowrap}

/* Folds: closed by default, one open at a time (shared name), Technical the only level inside Details. */
.ap[data-kind="call"] details > summary{justify-content:flex-start;gap:.3rem;border-radius:8px}
.ap[data-kind="call"] details > summary .fold-label{flex:0 1 auto}
.ap[data-kind="call"] .ap-main > .ap-fold,.ap-task > .ap-fold{margin:.6rem 0 0}
.ap[data-kind="call"] .ap-main > .ap-fold > summary,.ap-task > .ap-fold > summary,.ap-technical > summary,.ap-mail-more > summary{padding:.3rem 0;color:var(--muted);font-size:.86rem;font-weight:500}
.ap[data-kind="call"] .ap-main > .ap-fold > summary:hover,.ap-task > .ap-fold > summary:hover,.ap-technical > summary:hover{color:var(--text)}
.ap[data-kind="call"] .ap-main > .ap-details{margin-top:1rem;padding-top:.5rem;border-top:1px solid var(--line)}
.ap[data-kind="call"] .ap-fold-body{padding:.35rem 0 .25rem;font-size:inherit}
.ap-details .ap-row{grid-template-columns:6.5rem minmax(0,1fr);font-size:.88rem}
.ap-technical{margin:.6rem 0 0}
.ap-technical dl.facts{grid-template-columns:6.5rem minmax(0,1fr);gap:.25rem .75rem;font-size:.8rem;margin:.35rem 0 0}
.ap-technical dl.facts dt{font-weight:500}
.ap-sub{font-size:.8rem;font-weight:600;color:var(--muted);margin:.6rem 0 .3rem}
.ap .ap-args pre.args{font-size:.8rem;margin-top:.35rem}

/* The decision. Phones: the shared bar pins it. Wide screens: it sticks to the bottom of the window. */
.ap[data-kind="call"] .ap-decide{margin:1rem 0 0}
@media (min-width:56rem){.ap[data-kind="call"] .ap-decide{position:sticky;bottom:0;z-index:5;padding:.75rem 0 1rem;background:linear-gradient(to bottom,transparent,var(--page) 35%)}}
.ap[data-kind="call"] .ap-decide > .ap-note{text-align:center}
/* Approve once, with a menu for approving for longer: one primary button, labelled with the choice. */
.ap-split{position:relative;display:flex;flex:1;min-width:0}
/* !important: shadcn's utilities sit in a later cascade layer than these rules. */
/* The label keeps room on both sides of the divider and stays on one line. The bar
   clips its buttons; a long allow label may use this one's padding instead. */
.ap-split .btn{border-top-right-radius:0 !important;border-bottom-right-radius:0 !important;padding-left:.85rem !important;padding-right:.85rem !important;white-space:nowrap !important;overflow:visible}
.ap-split:has(input[type="radio"][name="scope"]:not([value="once"]):checked) > [data-heel-ceremony="approve-once"]{display:none !important}
.ap-allow-btn{display:none;flex:1;min-width:0}
${ALLOW_BUTTON_CSS}
/* An allow label is longer than "Approve once": the approve side takes 3 parts to Deny's 2. */
.ap[data-kind="call"] .ap-bar:has(.ap-split input[type="radio"][name="scope"]:not([value="once"]):checked) > .ap-bar-yes{flex-grow:3}
.ap[data-kind="call"] .ap-bar:has(.ap-split input[type="radio"][name="scope"]:not([value="once"]):checked) > .ap-bar-no{flex-grow:2}
.ap-split-menu{flex:none;display:flex}
/* .ap-split-menu in the selector: the toggle is a <summary>, and the folds' summary rule above would round its left corners. */
.ap .ap-split-menu > .ap-split-toggle{display:inline-grid;place-items:center;width:2.75rem;min-height:2.5rem;height:100%;padding:0 .7rem;border-radius:0 6px 6px 0;background:var(--accent);color:var(--accent-text);box-shadow:inset 1px 0 0 color-mix(in srgb,var(--accent-text) 25%,transparent)}
.ap .ap-split-toggle svg{width:1rem;height:1rem;transition:transform .2s}
.ap .ap-split-menu[open] > .ap-split-toggle svg{transform:rotate(180deg)}
.ap-split:has(:disabled) .ap-split-toggle{opacity:.5;pointer-events:none}
.ap-menu{position:absolute;right:0;bottom:calc(100% + .5rem);z-index:40;width:min(22rem,calc(100vw - 1.5rem));max-height:min(70vh,30rem);overflow:auto;padding:.85rem;border:1px solid var(--line);border-radius:14px;background:var(--bg);color:var(--text);box-shadow:0 18px 50px -12px rgb(0 0 0 / .35)}
fieldset.ap-allow{border:0;padding:0;margin:0;min-width:0}
.ap-allow legend{padding:0;margin:0 0 .4rem;font-weight:600;font-size:.9rem}
.ap-allow .choice{display:flex;gap:.55rem;align-items:flex-start;padding:.45rem .55rem;border-radius:10px;margin:0 0 .25rem;font-size:.9rem;cursor:pointer}
.ap-allow .choice input{margin-top:.25rem}
.ap-allow .choice:has(input:checked){background:var(--surface)}
.ap-allow .choice.is-broad{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--warn) 35%,transparent)}
.ap-broad{display:inline-block;margin-left:.2rem;padding:0 .45rem;border-radius:999px;background:var(--warn-bg);color:var(--warn);font-size:.7rem;font-weight:600}
.ap-pills{display:flex;flex-wrap:wrap;gap:.35rem;margin:.5rem 0 0}
.ap-allow:has(input[value="once"]:checked) .ap-pills,.ap-allow:has(input[value="once"]:checked) > .ap-note{display:none}
.ap-pill{position:relative}
.ap-pill input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer}
.ap-pill span{display:inline-block;padding:.3rem .75rem;border-radius:999px;box-shadow:inset 0 0 0 1px var(--line);font-size:.85rem}
.ap-pill input:checked + span{background:var(--accent);color:var(--accent-text);box-shadow:none}
.ap-pill input:focus-visible + span{outline:2px solid var(--focus);outline-offset:2px}
/* A decided call: the word with its icon is the title. */
.ap-outcome{display:flex;gap:.65rem;align-items:center}
.ap-outcome-icon{display:inline-flex}
.ap-outcome-icon svg{width:1.75rem;height:1.75rem}
.ap-outcome[data-tone="error"] .ap-outcome-icon{color:var(--danger)}
.ap-outcome[data-tone="ok"] .ap-outcome-icon{color:var(--ok)}
.ap-outcome[data-tone="info"] .ap-outcome-icon{color:var(--info)}
.ap-outcome[data-tone="muted"] .ap-outcome-icon{color:var(--muted)}
/* Focus: a ring only for the keyboard, following each element's own radius. */
.ap[data-kind="call"] :is(a,summary,input,select):focus{outline:none}
.ap[data-kind="call"] :is(a,summary,select):focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.ap[data-kind="call"] input[type="radio"]:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:999px}
@media (max-width:36rem){
  .ap[data-kind="call"] .ap-title{font-size:1.2rem}
  .ap[data-kind="call"] .ap-title:has(.ap-outcome){font-size:1.75rem}
  .ap-content,.ap-task{padding:.75rem .85rem}
}
`;
