import type { IconSvgObject } from "@hugeicons/core-free-icons/types";
import { type Html, html } from "./html.ts";

export function navIcon(icon: IconSvgObject): Html {
  const paths = icon.map(([tag, { d, strokeWidth }]) => {
    if (tag !== "path" || typeof d !== "string") {
      throw new TypeError("Expected a navigation icon made of SVG paths");
    }
    return html`<path d="${d}" stroke-width="${strokeWidth}"/>`;
  });
  return html`<svg class="nav-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}
