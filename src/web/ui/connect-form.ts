import { ceremonyButton } from "./ceremony.ts";
import { flag, type Html, html, trusted } from "./html.ts";
import { serviceLogo } from "./logos.ts";
import { LIST_AFTER, OTHER_CHOICES, type ServiceChoice } from "./service-choices.ts";

/** lucide's chevron-left and chevron-right, for Back and the list rows. */
const CHEVRON_LEFT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>`;
const CHEVRON_RIGHT_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`;
/** lucide's terminal, for Any CLI. */
const TERMINAL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19h8"/><path d="m4 17 6-6-6-6"/></svg>`;

/**
 * Step 1's behaviour, in one small script that runs once per dialog:
 * - Search filters the rows by name and other words ("mail" finds Gmail).
 * - Arrow keys move through the visible rows without picking; Enter or
 *   Space picks. From the search field, Down goes to the first row and
 *   Enter picks the first match. Escape closes the dialog (the browser's own).
 * - Picking fills in the name (until you type your own) and the key's help
 *   line. With a mouse it focuses the name; on a touch screen it doesn't,
 *   so the keyboard can't cover the Connect button.
 * - On open, with a mouse, focus lands in search; on touch it doesn't, so
 *   the keyboard doesn't cover the list.
 */
const CONNECT_SCRIPT = `(() => {
  const form = document.currentScript.previousElementSibling;
  const dialog = form.closest("dialog");
  const search = form.querySelector(".connect-search");
  const empty = form.querySelector(".svc-empty");
  const fine = () => matchMedia("(pointer: fine)").matches;
  const rows = () => [...form.querySelectorAll(".svc-tile")].filter((t) => !t.hidden);
  const radios = () => rows().map((t) => t.querySelector(".svc-radio"));
  const filter = () => {
    const words = search.value.toLowerCase().trim().split(/\\s+/).filter(Boolean);
    for (const tile of form.querySelectorAll(".svc-tile")) {
      const hay = tile.dataset.find;
      tile.hidden = !words.every((w) => hay.includes(w));
    }
    for (const group of form.querySelectorAll(".svc-list")) {
      const label = group.previousElementSibling;
      const any = [...group.children].some((t) => !t.hidden);
      group.hidden = !any;
      if (label && label.classList.contains("svc-group")) label.hidden = !any;
    }
    empty.hidden = rows().length > 0;
  };
  const pick = (radio) => {
    radio.checked = true;
    radio.dispatchEvent(new Event("change", { bubbles: true }));
  };
  search.addEventListener("input", filter);
  search.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") { event.preventDefault(); radios()[0]?.focus(); }
    if (event.key === "Enter") { event.preventDefault(); const first = radios()[0]; if (first) pick(first); }
  });
  form.querySelector(".svc-grid").addEventListener("keydown", (event) => {
    const radio = event.target.closest(".svc-radio");
    if (!radio) return;
    const list = radios();
    const at = list.indexOf(radio);
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      const next = list[at + step];
      if (next) next.focus();
      else if (step < 0) search.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(radio);
    }
  });
  empty.querySelector("button").addEventListener("click", () => {
    const mcp = form.querySelector('.svc-radio[value="mcp"]');
    search.value = "";
    filter();
    pick(mcp);
  });
  form.querySelector(".svc-grid").addEventListener("change", (event) => {
    const radio = event.target.closest(".svc-radio");
    const name = document.getElementById("connect-alias");
    if (!radio || !name) return;
    if (!name.value || name.dataset.auto === "1") { name.value = radio.dataset.alias || ""; name.dataset.auto = name.value ? "1" : ""; }
    const help = document.getElementById("connect-help");
    help.textContent = radio.dataset.help ? radio.dataset.help + ". " : "";
    if (radio.dataset.keyPage) {
      const link = document.createElement("a");
      link.href = radio.dataset.keyPage;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Get one";
      help.append(link);
    }
    const panel = form.closest(".ui-dialog-panel");
    if (panel) panel.scrollTop = 0;
    if (fine() && radio.dataset.need !== "cli") name.focus();
  });
  form.querySelector(".connect-back").addEventListener("click", () => {
    const was = form.querySelector(".svc-radio:checked");
    for (const r of form.querySelectorAll(".svc-radio")) r.checked = false;
    (was || radios()[0])?.focus();
  });
  if (dialog) {
    new MutationObserver(() => {
      if (dialog.open && fine() && !form.querySelector(".svc-radio:checked")) search.focus();
    }).observe(dialog, { attributes: true, attributeFilter: ["open"] });
  }
  if (search.value) filter();
})();`;

/** Any CLI has no logo of its own, so it shows a terminal. */
function serviceMark(c: ServiceChoice): Html {
  if (c.need === "cli") {
    return html`<span class="svc-logo svc-letter" aria-hidden="true">${trusted(TERMINAL)}</span>`;
  }
  return serviceLogo(c.value, c.name);
}

/** ` data-<name>="<value>"`, or nothing when there is no value. */
function dataAttr(name: string, value: string | undefined): Html | "" {
  if (!value) return "";
  return html` data-${name}="${value}"`;
}

/** Tiles while there are few services, one column past `LIST_AFTER`. */
function layoutFor(count: number): "list" | "grid" {
  if (count > LIST_AFTER) return "list";
  return "grid";
}

function helpSentence(help: string | undefined): string {
  if (!help) return "";
  return `${help}. `;
}

function getOneLink(keyPage: string | undefined): Html | "" {
  if (!keyPage) return "";
  return html`<a href="${keyPage}" target="_blank" rel="noopener noreferrer">Get one</a>`;
}

function serviceRow(c: ServiceChoice, picked: string | null): Html {
  const find = `${c.name} ${c.value} ${c.terms ?? ""}`.toLowerCase();
  return html`<label class="svc-tile" data-find="${find}">
    <input type="radio" class="svc-radio" name="service" value="${c.value}" data-need="${c.need}" data-alias="${c.alias}"${dataAttr("help", c.help)}${dataAttr("key-page", c.keyPage)}${flag("checked", c.value === picked)} />
    ${serviceMark(c)}
    <span class="svc-tile-name">${c.name}</span>
    <span class="svc-tile-go" aria-hidden="true">${trusted(CHEVRON_RIGHT_SVG)}</span>
  </label>`;
}

/**
 * The add-a-connection form, in its dialog, in two steps. Step 1: a search
 * field and the services, as tiles while there are few and as a one-column
 * list past `LIST_AFTER`, scrolling under the search field, with MCP server
 * and Any CLI always last under Other. Picking one is step 2: Back and the
 * service as a chip, the name, the key or URL it needs, and the Connect
 * button pinned to the bottom of the dialog. Which step shows follows the
 * picked radio in CSS (`:has`). A div, not a form: nothing here can ever
 * submit, so the key can't end up in a URL. The connect ceremony reads
 * every field in it.
 */
export function connectForm(
  picked: string | null,
  choices: readonly ServiceChoice[],
  query: string,
): Html {
  const all = [...choices, ...OTHER_CHOICES];
  const chosen = all.find((c) => c.value === picked);
  return html`<div id="connect-form" class="connect-form" data-layout="${layoutFor(choices.length)}">
    <input type="hidden" name="op" value="connect" />
    <input type="search" class="connect-search" aria-label="Search services" placeholder="Search" autocomplete="off" spellcheck="false" value="${query}" />
    <fieldset class="svc-grid">
      <legend class="visually-hidden">Service</legend>
      <button type="button" class="connect-back">${trusted(CHEVRON_LEFT)}Back</button>
      <div class="svc-scroll">
        <div class="svc-list">${choices.map((c) => serviceRow(c, picked))}</div>
        <p class="svc-group">Other</p>
        <div class="svc-list svc-other">${OTHER_CHOICES.map((c) => serviceRow(c, picked))}</div>
        <p class="svc-empty muted" hidden>No match. Try <button type="button" class="svc-empty-mcp">MCP server</button> for anything else.</p>
      </div>
    </fieldset>
    <div id="connect-fields" class="connect-fields">
      <div class="connect-field connect-name">
        <label for="connect-alias">Name</label>
        <input id="connect-alias" name="alias" maxlength="64" autocomplete="off" placeholder="notes" autocapitalize="off" autocorrect="off" spellcheck="false" value="${chosen?.alias ?? ""}" oninput="this.dataset.auto=''"${chosen !== undefined && chosen.alias !== "" && trusted(' data-auto="1"')} />
      </div>
      <div class="connect-field" data-for="mcp">
        <label for="connect-url">Server URL</label>
        <input id="connect-url" name="url" placeholder="https://notes.example.com/mcp" autocomplete="off" />
      </div>
      <div class="connect-field" data-for="mcp">
        <label for="connect-oauth">Signs in with OAuth?</label>
        <select id="connect-oauth" name="oauth">
          <option value="yes">Yes (most do): sign in after</option>
          <option value="no">No: it needs no sign-in</option>
        </select>
      </div>
      <div class="connect-field" data-for="key">
        <label for="connect-key">Key or token</label>
        <input id="connect-key" name="key" type="password" autocomplete="off" />
        <p id="connect-help" class="muted">${helpSentence(chosen?.help)}${getOneLink(chosen?.keyPage)}</p>
      </div>
      <p class="muted" data-for="signin">You sign in after.</p>
      <div class="connect-field" data-for="cli">
        <p class="muted">Run this on heel's host:</p>
        <pre class="args">heel connect cli gh --as gh --bin /usr/bin/gh --credential-stdin</pre>
      </div>
      <div class="connect-go">
        <p id="connect-status" class="connect-status" role="status" aria-live="polite"></p>
        ${ceremonyButton({
          callback: { handler: "manageAccount" },
          intent: "manage-account",
          label: "Connect with your passkey",
          tone: "primary",
          binding: {},
          optionsFrom: "connect-form",
          statusId: "connect-status",
        })}
      </div>
    </div>
  </div>
  <script>${trusted(CONNECT_SCRIPT)}</script>`;
}
