/**
 * Builds the site's docs pages from the repo (this app lives in docs/site/), so the docs are written once
 * (runs before `next dev` and `next build`):
 *
 * - docs/*.md become pages under /docs. design/ and research/ stay in the repo.
 * - The README's Install, Quick start and What it does sections become /docs.
 * - Each page's H1 becomes its title, and the first paragraph its description.
 * - Links between docs stay relative; links to other repo files go to GitHub.
 * - The logo, favicons and the video are copied into public/.
 * - CHANGELOG.md is copied to content/changelog.md for /changelog.
 *
 * Everything this writes is ignored by git (site/.gitignore).
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(site, "..", "..");
const out = join(site, "content", "docs");
const GITHUB = "https://github.com/akhileshrangani4/heel/blob/main/";

/** The sidebar, in groups and in order: [page, file in docs/]. `index` is the docs home. */
const GROUPS = [
  [
    "Get started",
    [
      ["index", "introduction.md"],
      ["quickstart", "quickstart.md"],
    ],
  ],
  [
    "Use heel",
    [
      ["connect", "connect.md"],
      ["agents", "agents.md"],
      ["rules", "rules.md"],
      ["approvals", "approvals.md"],
      ["running", "running.md"],
    ],
  ],
  [
    "Reference",
    [
      ["rules-reference", "rules-reference.md"],
      ["cli", "cli.md"],
      ["configuration", "configuration.md"],
      ["security", "security.md"],
    ],
  ],
  [
    "About",
    [["why", "why.md"]],
  ],
];
const PAGES = GROUPS.flatMap(([, pages]) => pages);

/** Page titles by docs file, from each page's H1. */
const TITLES = new Map(
  PAGES.map(([, file]) => {
    const h1 = /^# (.+)$/m.exec(readFileSync(join(repo, "docs", file), "utf8"));
    return [file, h1?.[1].trim() ?? file];
  }),
);

function fragment(hash) {
  if (!hash) return "";
  return `#${hash}`;
}

function pageUrl(slug) {
  if (slug === "index") return "/docs";
  return `/docs/${slug}`;
}

/** Rewrites links for the site. `from` is the page's directory in the repo. */
function links(markdown, from) {
  // Link text that is just a file name ([docs/running.md](...)) reads as the page's title.
  const named = markdown.replace(/\[(?:docs\/)?([a-z-]+\.md)\]\(/g, (whole, file) => {
    if (!TITLES.has(file)) return whole;
    return `[${TITLES.get(file)}](`;
  });
  return named.replace(/\]\(([^)\s]+)\)/g, (whole, target) => {
    if (/^(https?:|mailto:|#|\/)/.test(target)) return whole;
    const [path, hash] = target.split("#");
    const resolved = relative(repo, join(from, path));
    const anchor = fragment(hash);
    if (resolved === "README.md") return `](/docs${anchor})`;
    const page = PAGES.find(([, file]) => resolved === `docs/${file}`);
    if (page) return `](${pageUrl(page[0])}${anchor})`;
    if (resolved.startsWith("docs/images/")) return `](/docs-images/${resolved.split("/").pop()})`;
    if (resolved.startsWith("assets/")) return `](/${resolved.split("/").pop()})`;
    return `](${GITHUB}${resolved}${anchor})`;
  });
}

/** `<img src="images/x.png">` in a page, as the site serves it. */
function images(markdown) {
  return markdown.replace(/src="images\/([^"]+)"/g, 'src="/docs-images/$1"');
}

/** Front matter from the H1 and first paragraph; the H1 itself is dropped. */
function page(markdown, from, fallbackTitle) {
  let text = markdown.replace(/^\[README\]\([^\n]*\n\n/m, "");
  const h1 = /^# (.+)\n+/m.exec(text);
  const title = h1?.[1].trim() ?? fallbackTitle;
  if (h1) text = text.slice(0, h1.index) + text.slice(h1.index + h1[0].length);
  const first = text
    .split(/\n{2,}/)
    .find((p) => p.trim() && !/^[#|`!<\-\d[]/.test(p.trim()));
  // The first full sentence, for metadata and the prev/next cards.
  const plain = (first ?? "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const sentence = /^.*?[.!?](?=\s|$)/.exec(plain);
  const description = sentence?.[0] ?? "";
  const yaml = (s) => JSON.stringify(s);
  return `---\ntitle: ${yaml(title)}\ndescription: ${yaml(description)}\n---\n\n${images(links(text.trim(), from))}\n`;
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// The changelog page (/changelog) reads release-please's CHANGELOG.md as it
// was at this release: the site deploys only on release.
copyFileSync(join(repo, "CHANGELOG.md"), join(site, "content", "changelog.md"));

// When each release shipped, to the second, from release-please's release
// commits. CHANGELOG.md dates a release in UTC; the page shows this time in
// the reader's own time zone instead.
const released = {};
const log = spawnSync("git", ["log", "--format=%cI%x09%s", "--grep=^chore(main): release "], {
  cwd: repo,
  encoding: "utf8",
});
for (const line of (log.stdout ?? "").split("\n")) {
  const match = /^(\S+)\tchore\(main\): release (\d+\.\d+\.\d+)/.exec(line);
  if (match && !(match[2] in released)) released[match[2]] = match[1];
}
writeFileSync(join(site, "content", "released.json"), `${JSON.stringify(released, null, 2)}\n`);

for (const [slug, file] of PAGES) {
  const text = readFileSync(join(repo, "docs", file), "utf8");
  writeFileSync(join(out, `${slug}.md`), page(text, join(repo, "docs"), slug));
}

writeFileSync(
  join(out, "meta.json"),
  `${JSON.stringify(
    {
      title: "heel",
      pages: GROUPS.flatMap(([group, pages]) => [`---${group}---`, ...pages.map(([slug]) => slug)]),
    },
    null,
    2,
  )}\n`,
);

const pub = join(site, "public");
mkdirSync(pub, { recursive: true });
for (const file of [
  "assets/logo/heel-icon.svg",
  "assets/logo/heel-icon-32.png",
  "assets/logo/heel-icon-180.png",
  "assets/logo/heel-icon-512.png",
  "assets/heel.gif",
  "assets/heel.mp4",
]) {
  copyFileSync(join(repo, file), join(pub, file.split("/").pop()));
}
const shots = join(pub, "docs-images");
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });
for (const file of readdirSync(join(repo, "docs", "images"))) {
  copyFileSync(join(repo, "docs", "images", file), join(shots, file));
}
console.error(`synced ${PAGES.length} docs pages`);
