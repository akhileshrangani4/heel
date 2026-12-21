/** Styles for the connections page, appended to the shared stylesheet in theme.ts. */
export const CONNECTIONS_CSS = `
.svc-logo{display:inline-grid;place-items:center;flex:none;width:2.25rem;height:2.25rem;border-radius:8px;background:var(--bg);box-shadow:inset 0 0 0 1px var(--line);color:var(--text)}
.svc-logo svg{width:1.25rem;height:1.25rem;display:block}
.svc-letter{background:var(--surface);color:var(--muted);font-weight:500;font-size:1rem}
.svc-image{background:#fff;overflow:hidden}
.svc-image img{width:1.5rem;height:1.5rem;display:block;object-fit:contain}
.conn-page-head{display:flex;justify-content:space-between;align-items:flex-start;gap:1rem;flex-wrap:wrap;margin-bottom:.5rem}
.conn-page-head h1{margin-bottom:.25rem}
.conn-page-head p{margin:0;max-width:40rem}
.conn-page-head .btn{flex:none}
.conn-table{margin:1rem 0 1.5rem;background:var(--bg);border:1px solid var(--line);border-radius:8px}
.conn-table-head{margin:0;padding:.6rem 1rem;background:var(--surface);border-bottom:1px solid var(--line);border-radius:12px 12px 0 0;color:var(--muted);font-size:.8125rem;font-weight:500}
.conn-rows{list-style:none;margin:0;padding:0}
.conn-rows > .conn{position:relative;display:block;margin:0;padding:.75rem 1rem;border-top:1px solid var(--line)}
.conn-rows > .conn:first-child{border-top:0}
@media (hover:hover){.conn-rows > .conn:hover{background:color-mix(in srgb,var(--surface) 60%,transparent)}}
.conn-rows > .conn:last-child{border-radius:0 0 8px 8px}
/* One grid for every row, so status, action and chevron line up down the list. */
.conn-main{display:grid;grid-template-columns:2.25rem minmax(0,1fr) auto 1rem;align-items:center;gap:.25rem 1rem}
.conn-icon{display:inline-flex}
.conn-id{min-width:0}
.conn-rows .conn-name{font-size:.875rem;font-weight:600;margin:0;overflow-wrap:anywhere}
.conn-link{color:inherit;text-decoration:none}
/* The whole row opens the account's page; its own buttons sit above that link. */
.conn-link::after{content:"";position:absolute;inset:0}
.conn-link:focus-visible{outline:none}
.conn:has(.conn-link:focus-visible){outline:3px solid var(--focus);outline-offset:-3px}
.conn-rows .conn-kind{margin:.1rem 0 0;font-size:.8125rem}
.conn-status{justify-self:end}
.conn-chev{display:inline-flex;color:var(--muted)}
.conn-chev svg{width:1rem;height:1rem}
.acct{max-width:48rem}
.acct-back{display:inline-flex;align-items:center;gap:.25rem;margin:0 0 1rem;color:var(--muted);font-size:.8125rem;text-decoration:none}
.acct-back svg{width:1rem;height:1rem}
@media (hover:hover){.acct-back:hover{color:var(--text)}}
.acct-head{display:flex;align-items:center;gap:1rem;margin:0 0 1.5rem}
.acct-logo{flex:none}
.acct-id{min-width:0;flex:1}
.acct-id h1{margin:0;font-size:1.5rem;line-height:1.25;font-weight:600;letter-spacing:-.02em;overflow-wrap:anywhere}
.acct-id p{margin:.15rem 0 0;font-size:.875rem;overflow-wrap:anywhere}
.acct-side{display:flex;align-items:center;gap:.75rem;flex:none}
.acct-side form{margin:0}
.acct > .notice,.acct > .conn-hint{margin:0 0 1rem}
/* Settings cards (taste/vercel): a body, then a footer bar with the card's action. */
.set-card{margin:0 0 1.25rem;border:1px solid var(--line);border-radius:8px;background:var(--bg);overflow:hidden}
.set-body{padding:1.25rem 1.5rem}
.set-body h2{margin:0;font-size:1.25rem;font-weight:600;letter-spacing:-.01em}
.set-body h3{margin:0 0 .5rem;font-size:.875rem;font-weight:600}
.set-desc{margin:.35rem 0 0;color:var(--muted);font-size:.875rem;max-width:40rem}
.set-foot{display:flex;align-items:center;justify-content:flex-end;gap:.75rem;min-height:3.25rem;padding:.65rem 1.5rem;border-top:1px solid var(--line);background:var(--surface);font-size:.8125rem}
.set-foot > p{margin:0 auto 0 0}
.set-foot form{margin:0}
.set-foot-form{justify-content:flex-start}
.set-foot-field{display:block;width:14rem;flex:none}
.set-foot-field select,.set-foot-field .ui-select{display:block;width:100%}
/* Approvers, one block per scope: who decides every call, then each repo. */
.set-scope{padding:1.25rem 1.5rem;border-top:1px solid var(--line)}
.set-scope-head h3{margin:0;font-size:.875rem;font-weight:600}
.set-scope-head p{margin:.2rem 0 0;font-size:.8125rem}
.set-scope .set-rows{margin-top:.85rem}
.set-scope .set-field{margin-top:1rem}
.set-scope-foot{display:flex;justify-content:flex-end;margin-top:1rem}
/* One line that grows as groups are added; the shared textarea style starts at four. */
.set-scope textarea{min-height:2.25rem!important}
.set-add{border-top:1px solid var(--line)}
.set-add > summary{padding:.9rem 1.5rem;font-size:.875rem;font-weight:500;cursor:pointer;list-style:none}
.set-add > summary::-webkit-details-marker{display:none}
.set-add > summary::before{content:"+ "}
.set-add[open] > summary::before{content:"− "}
.set-add > .set-scope{border-top:0;padding-top:0}
.set-foot + .set-foot{border-top:1px solid var(--line)}
.set-foot-form > .muted{margin-right:auto;white-space:nowrap}
.acct-notice-row{display:flex;align-items:center;justify-content:space-between;gap:.75rem 1rem;flex-wrap:wrap;width:100%}
.acct-notice-row p{margin:0;flex:1 1 18rem}
.acct-name > summary{list-style:none;cursor:pointer}
.acct-name > summary::-webkit-details-marker{display:none}
.acct-name-toggle{display:inline-block;margin-top:.15rem;color:var(--muted);font-size:.8125rem;text-decoration:underline;text-underline-offset:3px}
.acct-name .when-open,.acct-name[open] .when-closed{display:none}
.acct-name[open] .when-open{display:inline}
.acct-name h1 .when-open{overflow-wrap:anywhere}
/* The details: one label column, so every value starts at the same place. */
.set-facts{display:grid;grid-template-columns:9rem minmax(0,1fr);gap:.75rem 1.5rem;margin:1rem 0 0;font-size:.875rem;align-items:center}
.set-facts dt{color:var(--muted)}
.set-facts dd{margin:0;min-width:0;overflow-wrap:anywhere}
/* A value to copy: monospace on a quiet fill, with its button inside the field. */
.set-copy{display:flex;align-items:center;gap:.5rem;min-width:0;max-width:100%;min-height:2.25rem;padding:.3rem .25rem .3rem .75rem;border:1px solid var(--line);border-radius:6px;background:var(--surface)}
.set-copy code{flex:1;min-width:0;overflow-wrap:anywhere;font-size:.8125rem;background:none;padding:0}
.set-copy .btn{flex:none}
.set-field{display:grid;gap:.4rem;margin:1.25rem 0 0}
.set-label{font-size:.8125rem;font-weight:500}
.set-rows{list-style:none;margin:1rem 0 0;padding:0;border:1px solid var(--line);border-radius:6px}
.set-row{display:flex;align-items:center;justify-content:space-between;gap:1rem;min-height:3rem;padding:.4rem .9rem;border-top:1px solid var(--line);font-size:.875rem}
.set-row:first-child{border-top:0}
.set-row form{margin:0}
.set-row-flush{margin:1.25rem 0 0;padding:0;border:0;min-height:0}
.set-danger{border-color:color-mix(in srgb,var(--danger) 35%,var(--line))}
.set-danger .set-foot{background:color-mix(in srgb,var(--danger) 6%,var(--surface))}
/* An on/off choice inside a form: a switch, kept a real checkbox so the form reads it. */
.ui-toggle{appearance:none;position:relative;flex:none;width:2.25rem;height:1.25rem;margin:0;border-radius:999px;background:var(--border);cursor:pointer;transition:background-color .15s}
.ui-toggle::after{content:""}
.ui-toggle:checked{background:var(--accent)}
.ui-toggle:checked::after{transform:translateX(1rem)}
.ui-toggle:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
@media (prefers-reduced-motion:reduce){.ui-toggle,.ui-toggle::after{transition:none}}
.conn-empty-icon{background:var(--surface);color:var(--muted)}
.conn-empty .btn{margin-top:.6rem}
.connect-form{display:grid;gap:.75rem}
.connect-search{width:100%}
.svc-grid{margin:0;padding:0;border:0;min-width:0}
.svc-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(12.5rem,1fr));gap:.5rem}
.svc-group{margin:.75rem 0 .4rem;font-size:.75rem;font-weight:500;color:var(--muted)}
.svc-empty{margin:.5rem 0 0;font-size:.875rem}
.svc-empty-mcp{padding:0;border:0;background:none;color:var(--link);font:inherit;text-decoration:underline;text-underline-offset:.2em;cursor:pointer}
.connect-back{display:none;align-items:center;gap:.25rem;padding:.35rem .6rem .35rem .35rem;border:0;border-radius:6px;background:none;color:var(--text);font:inherit;font-size:.875rem;font-weight:500;cursor:pointer}
.connect-back:hover{background:var(--surface)}
.connect-back svg{width:1rem;height:1rem}
.svc-tile{position:relative;display:flex;align-items:center;gap:.7rem;padding:.6rem .75rem;border:1px solid var(--line);border-radius:8px;background:var(--bg);cursor:pointer;transition:border-color .15s,background-color .15s}
.svc-tile:hover{background:var(--surface)}
.svc-tile:has(.svc-radio:focus-visible){outline:3px solid var(--focus);outline-offset:2px}
.svc-radio{position:absolute;opacity:0;width:1px;height:1px;margin:0}
.svc-tile-name{flex:1;min-width:0;font-weight:500;font-size:.875rem;overflow-wrap:anywhere}
.svc-tile-go{display:none;flex:none;color:var(--muted)}
.svc-tile-go svg{width:1rem;height:1rem}
.svc-letter svg{width:1.1rem;height:1.1rem}
/* Many services: one column of compact rows that scrolls under the search field. */
.connect-form[data-layout="list"] .svc-scroll{max-height:max(8rem,calc(100dvh - 16rem));overflow:auto;overscroll-behavior:contain;padding:.25rem;border:1px solid var(--line);border-radius:8px}
.connect-form[data-layout="list"] .svc-list{display:flex;flex-direction:column;gap:0}
.connect-form[data-layout="list"] .svc-tile{padding:.4rem .5rem;border:0;border-radius:6px}
.connect-form[data-layout="list"] .svc-tile .svc-logo{width:1.75rem;height:1.75rem;border-radius:6px}
.connect-form[data-layout="list"] .svc-tile .svc-logo svg{width:1rem;height:1rem}
.connect-form[data-layout="list"] .svc-tile-go{display:inline-flex}
.connect-form[data-layout="list"] .svc-group{margin:.5rem .5rem .25rem}
.connect-form[data-layout="list"] .svc-empty{margin:.5rem}
.connect-fields{display:grid;gap:.75rem}
.connect-field{display:grid;gap:.3rem}
.connect-field label{font-weight:500;font-size:.875rem}
.connect-field p,.connect-fields > p{margin:0;font-size:.8125rem}
.connect-field pre.args{margin:0}
.connect-go{position:sticky;bottom:-1.4rem;z-index:1;display:grid;gap:.4rem;margin:0 -1.25rem -1.4rem;padding:.75rem 1.25rem calc(1rem + var(--safe-b));background:var(--bg);border-top:1px solid var(--line)}
.connect-go .btn{width:100%}
.connect-status{margin:0;font-size:.8125rem;color:var(--muted)}
@supports selector(:has(*)){
  /* Step 1: search and the services. Step 2, once one is picked: Back, the service as a chip, and its fields. */
  .connect-form:not(:has(.svc-radio:checked)) .connect-fields{display:none}
  .connect-form:has(.svc-radio:checked) :is(.connect-search,.svc-group,.svc-empty,.svc-tile-go){display:none}
  .connect-form:has(.svc-radio:checked) .svc-grid{display:flex;align-items:center;gap:.5rem}
  .connect-form:has(.svc-radio:checked) :is(.svc-scroll,.svc-list){display:contents}
  .connect-form:has(.svc-radio:checked) .connect-back{display:inline-flex;padding-left:.35rem}
  .connect-form:has(.svc-radio:checked) .svc-tile:not(:has(.svc-radio:checked)){display:none}
  .connect-form:has(.svc-radio:checked) .svc-tile{flex:none;padding:.3rem .7rem .3rem .35rem;border:1px solid var(--line);border-radius:999px;gap:.45rem;background:var(--surface);cursor:default}
  .connect-form:has(.svc-radio:checked) .svc-tile .svc-logo{width:1.6rem;height:1.6rem;border-radius:999px}
  .connect-form:has(.svc-radio:checked) .svc-tile .svc-logo svg{width:.95rem;height:.95rem}
  .ui-dialog:has(.svc-radio:checked) .connect-cli{display:none}
  .connect-form [data-for]{display:none}
  .connect-form:has(.svc-radio[data-need="key"]:checked) [data-for="key"],
  .connect-form:has(.svc-radio[data-need="mcp"]:checked) [data-for="mcp"],
  .connect-form:has(.svc-radio[data-need="cli"]:checked) [data-for="cli"],
  .connect-form:has(.svc-radio[data-need="signin"]:checked) [data-for="signin"]{display:grid}
  /* Any CLI is connected on heel's host: step 2 shows the command, with no name or Connect. */
  .connect-form:has(.svc-radio[data-need="cli"]:checked) :is(.connect-name,.connect-go){display:none}
}
.connect-cli{margin-top:1rem;border-top:1px solid var(--line);padding-top:.75rem;font-size:.875rem}
.connect-cli > summary{display:flex;align-items:center;justify-content:space-between;list-style:none;font-weight:500}
.connect-cli > summary::-webkit-details-marker{display:none}
.connect-cli .chev{width:1rem;height:1rem;color:var(--muted);transition:transform .15s}
.connect-cli[open] > summary .chev{transform:rotate(180deg)}
.connect-cli pre.args{margin-top:.5rem}
.conn-add{scroll-margin-top:1rem}
@media (max-width:36rem){
  .conn-main{grid-template-columns:2.25rem minmax(0,1fr) 1rem}
  .conn-chev{grid-column:3;grid-row:1}
  .conn-status{grid-column:2;grid-row:2;justify-self:start;margin-top:.35rem}
  .conn-page-head .btn{width:100%}
  .acct-head{flex-wrap:wrap}
  .acct-id h1{font-size:1.25rem}
  .acct-side{width:100%;justify-content:space-between}
  .set-body{padding:1rem}
  .set-foot{padding:.65rem 1rem;flex-wrap:wrap}
  .set-facts{grid-template-columns:1fr;gap:.2rem}
  .set-facts dd{margin-bottom:.6rem}
  .set-foot-form > .muted{flex-basis:100%}
  .set-foot-field{flex:1;width:auto;min-width:0}
  .connect-form[data-layout="grid"] .svc-list{grid-template-columns:repeat(2,minmax(0,1fr));gap:.4rem}
  .connect-form[data-layout="grid"] .svc-tile{gap:.5rem;padding:.5rem .55rem}
  .connect-form[data-layout="grid"] .svc-tile .svc-logo{width:1.75rem;height:1.75rem;border-radius:6px}
  .connect-form[data-layout="grid"] .svc-tile .svc-logo svg{width:1rem;height:1rem}
  .svc-tile-name{font-size:.8125rem}
}
`;
