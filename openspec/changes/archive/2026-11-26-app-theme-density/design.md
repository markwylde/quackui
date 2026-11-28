# Design

## Decisions

**D1. Theme by remapping tokens, not by rewriting classes.**
- Tailwind v4 utilities read CSS variables (`bg-stone-50` uses `var(--color-stone-50)`). A `.dark` class on `<html>` redefines the neutral scale (stone, plus white and ink) and the tint scales the app uses (duck, red, emerald, amber, sky) to dark equivalents.
- Every existing screen is therefore themed without touching its markup.
- The neutral scale is not a mirror: the dark surfaces are warm near-blacks (stone hue), and text steps are tuned for 4.5:1 contrast.
- `color-scheme` is set so native controls, scrollbars and date and time pickers follow the theme.

**D2. Preference.**
- `localStorage["quackui.theme"]` holds `light`, `dark` or `system`.
- An inline script in `index.html` applies the class before first paint.
- A small `theme.ts` module exposes `useTheme()` for the account menu. It listens to `prefers-color-scheme` while the preference is `system`.

**D3. Density.**
- The content max-width is removed. Main padding drops to 16px (24px at lg and above).
- The header is 56px tall and the sidebar 224px wide.
- Table cells are `px-4 py-2`, and gaps between page sections are 16px.
- Charts keep their colours, which were chosen to work on both themes. Chart grid and text use the neutral tokens.
