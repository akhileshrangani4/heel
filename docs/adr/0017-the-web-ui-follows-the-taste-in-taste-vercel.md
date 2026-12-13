# The web UI follows the taste in taste/vercel, and heel's own rules win over it

2026-12-07, Avi: "extract taste from this so that we can apply it on heel's ui. Because the UI is really vibe-coded." Avi picked vercel.com as the source.

Checked by `test/ui/taste-scale.test.ts` (radii, rem type sizes, weights, drop shadows, no movement on hover) and `test/ui/theme.test.ts` (the palette's contrast). Nothing checks the palette's hues. Those are in `src/web/ui/theme.ts` and are compared by eye against the canvas.

Before this, each page had been styled on its own. The hand-written CSS in `src/web/ui/theme.ts` and `src/web/ui/styles/` used 16 different corner radii, 25 shadows and about 37 font sizes, and no two pages agreed on what a card or a badge looked like.

`taste/vercel/index.html` is the reference now. It is a canvas of measured values from vercel.com and its Geist pages, written by the extract-taste skill. Open it in a browser. Its header lists the rules and its `:root` holds the values. What heel takes from it:

- **Greys with no hue.** Ink `#171717` and `#4d4d4d` on a `#fafafa` page with `#ffffff` panels; in dark, `#ededed` and `#a1a1a1` on `#000000` with `#0a0a0a` panels.
- **Hairlines, not shadows.** A panel is a 1px line on a flat fill. Only what floats over the page (menus, dialogs, the passkey message) has a shadow, and they share one: `--shadow-raised`.
- **Three radii:** 6 on controls, 8 on panels, 12 on anything raised. A full pill only on badges, counters, avatars and switches.
- **Eight type sizes and three weights:** 11, 12, 13, 14, 16, 20, 24 and 32px; 400 for text, 500 for labels and buttons, 600 for headings, which are tracked tight.
- **Colour means status.** Blue, red, amber and green appear only where they say something, each on a pale tint. The primary button is solid ink.
- **Nothing moves on hover.** A hover changes a fill or a line and nothing else.

Where the taste and heel disagree, heel wins:

- **The focus ring stays a 3px outline** and input borders stay at 3:1 against the page (WCAG 1.4.11). The source uses a hairline for both.
- **Deny is an outline with red text, never solid red,** so it doesn't shout louder than Approve.
- **Status is always said in words,** never by colour alone.
- **The face stays Inter with the system's fonts behind it.** heel ships no font files and asks no other server for one, and Inter is heel's face on useheel.dev. Geist was turned down for that reason.
- **Nothing is cut short.** The approval page shows every argument in full (I-57), whatever the source does with long text.

Also turned down: keeping the dot grid behind the app's pages. It reads as texture behind content, which the taste rules out. useheel.dev keeps its grid, and the sign-in page keeps its drawing.

Biome skips `taste/`. Its viewer, `canvas.js`, is copied in from the skill unedited, and the canvas is a reference to look at, not code heel runs.
