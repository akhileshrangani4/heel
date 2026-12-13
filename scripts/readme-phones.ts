/**
 * Draws the two phones in the README (`pnpm readme:phones`) from the
 * approval screenshots in docs/images, so run `pnpm docs:screenshots` first.
 * Each phone shows one whole screenshot, as the page draws it, so nothing on
 * a phone is drawn twice or cut short. Needs Chromium, like the browser tests.
 */
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

type Theme = "light" | "dark";

const PHONES = [
  { image: "approval-email", caption: "an email outside the company", tilt: -3 },
  { image: "approval-merge", caption: "a merge into main", tilt: 3 },
];

const COLORS = {
  light: { page: "#f6f5f1", dot: "#d9d6cc", frame: "#161616", screen: "#fafafa", ink: "#3a3a3a" },
  dark: { page: "#0d0d0d", dot: "#2a2a2a", frame: "#3a3a3a", screen: "#000", ink: "#bdbdbd" },
};

function dataUrl(name: string, theme: Theme): string {
  let file = `docs/images/${name}.png`;
  if (theme === "dark") file = `docs/images/${name}-dark.png`;
  return `data:image/png;base64,${readFileSync(file).toString("base64")}`;
}

function page(theme: Theme): string {
  const c = COLORS[theme];
  let statusInk = "#111";
  if (theme === "dark") statusInk = "#f2f2f2";
  const phones = PHONES.map(
    (phone) => `
    <figure style="transform: rotate(${phone.tilt}deg)">
      <div class="phone">
        <span class="tag">asks you</span>
        <div class="screen">
          <div class="status"><b>9:41</b><i class="island"></i><span class="bars"><i></i><i></i><i></i><i></i></span></div>
          <img src="${dataUrl(phone.image, theme)}" alt="">
        </div>
      </div>
      <figcaption>${phone.caption}</figcaption>
    </figure>`,
  ).join("");
  return `<!DOCTYPE html><html><head><style>
    * { box-sizing: border-box; margin: 0; }
    body { width: 1280px; height: 900px; display: flex; justify-content: center; align-items: center; gap: 150px;
      background: ${c.page}; background-image: radial-gradient(${c.dot} 1.2px, transparent 1.2px); background-size: 22px 22px;
      font-family: ui-monospace, "SF Mono", Menlo, monospace; }
    figure { display: flex; flex-direction: column; align-items: center; gap: 28px; }
    .phone { position: relative; width: 342px; padding: 11px; border-radius: 52px; background: ${c.frame};
      box-shadow: 0 30px 60px rgba(0,0,0,.18), 0 6px 14px rgba(0,0,0,.12); }
    .screen { border-radius: 42px; overflow: hidden; background: ${c.screen}; }
    .status { position: relative; height: 44px; display: flex; align-items: center; justify-content: space-between;
      padding: 0 28px 0 34px; color: ${statusInk}; font: 600 15px -apple-system, "Inter", sans-serif; }
    .island { position: absolute; left: 50%; top: 10px; width: 96px; height: 28px; margin-left: -48px; border-radius: 14px; background: #000; }
    .bars { display: flex; align-items: flex-end; gap: 2px; }
    .bars i { width: 3px; background: ${statusInk}; border-radius: 1px; }
    .bars i:nth-child(1) { height: 4px } .bars i:nth-child(2) { height: 6px } .bars i:nth-child(3) { height: 8px } .bars i:nth-child(4) { height: 10px }
    img { display: block; width: 320px; }
    .tag { position: absolute; top: -16px; right: -28px; z-index: 1; padding: 6px 14px; border-radius: 6px;
      background: #fbe7b0; border: 1px solid #e8c873; color: #8a5a00; font-size: 18px; transform: rotate(4deg); }
    figcaption { color: ${c.ink}; font-size: 20px; }
  </style></head><body>${phones}</body></html>`;
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 2,
  });
  const tab = await context.newPage();
  for (const theme of ["light", "dark"] as const) {
    await tab.setContent(page(theme));
    await tab.screenshot({ path: `assets/readme/approvals-${theme}.png` });
  }
} finally {
  await browser.close();
}
