# Proposal

## Why

The app reads like a blog: content is capped at about 1150px and centred, with generous padding everywhere, so wide screens waste most of their width. Data tools are used all day, often in dim rooms, and QuackUI has no dark theme.

## What Changes

- **Full width, denser:**
  - Pages use the full width of the window, with no content max-width.
  - Padding is tighter across the shell, headers, tables and cards.
- **Dark theme:**
  - Users choose Light, Dark or System (the default, which follows the OS) from the account menu.
  - The choice is remembered on the device and applied before first paint, so nothing flashes.
- Every screen is themed from one set of colour tokens, including the browser parts: scrollbars, selection, focus rings and form controls.

## Capabilities

### Modified Capabilities

- `app-shell`: the account menu gains a theme choice. The Primary navigation requirement drops "coming soon" sections, because every section is now built.

## Impact

- **Web only:**
  - `styles.css`: tokens, with a `.dark` palette that remaps the neutral and accent scales.
  - `index.html`: a pre-paint script that applies the theme.
  - `AppLayout`: density, full width and the theme menu.
  - Page tables and headers.
- No API changes.
