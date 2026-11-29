---

name: QuackUI
description: A self-hosted, Office-style desktop document suite for building reports on DuckDB.
colors:
duck: "#f5c518"
duck-rule: "#e2b21a"
duck-ink: "#a87a00"
duck-deep: "#5c4300"
duck-tint: "#fbf1cc"
duck-selected: "#fffbea"
duck-hover: "#ffd84d"
ink: "#1c1b18"
canvas: "#faf9f5"
surface: "#ffffff"
chrome: "#f3f1ea"
strip: "#f2f0ea"
line: "#dad6cb"
line-soft: "#ece9e1"
line-strip: "#e2ded3"
field: "#cfcabd"
fg: "#1c1b18"
fg-2: "#3a3832"
fg-3: "#4a473f"
fg-4: "#5f5b52"
fg-muted: "#8c877b"
fg-faint: "#b5b1a6"
title: "#1f1e1b"
title-fg: "#edebe4"
title-muted: "#b5b1a6"
title-field: "#34322d"
title-line: "#45433d"
title-badge: "#3d3519"
title-badge-fg: "#f5d766"
menu: "#2b2a26"
menu-active: "#3d3b35"
menu-line: "#45433d"
menu-fg: "#dedbd2"
warn-bg: "#fdf3cf"
warn-line: "#ebd88e"
warn-fg: "#4d3900"
ok: "#1e7a4c"
ok-bg: "#e6f3ea"
bad: "#a3261c"
bad-bg: "#fbeae7"
info: "#1d5a85"
info-bg: "#e9f2f8"
typography:
page-title:
fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
fontSize: "24px"
fontWeight: 600
lineHeight: 1.25
doc-title:
fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
fontSize: "20px"
fontWeight: 600
lineHeight: 1.25
preview-title:
fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
fontSize: "18px"
fontWeight: 600
lineHeight: 1.375
form-title:
fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
fontSize: "15px"
fontWeight: 600
panel-title:
fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
fontSize: "14px"
fontWeight: 600
body:
fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
fontSize: "13px"
fontWeight: 400
fontFeature: "\"cv11\", \"ss01\""
meta:
fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
fontSize: "12.5px"
fontWeight: 400
workspace:
fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
fontSize: "12px"
fontWeight: 400
section-label:
fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
fontSize: "11px"
fontWeight: 600
letterSpacing: "0.04em"
mono:
fontFamily: "ui-monospace, SF Mono, Cascadia Mono, Menlo, Consolas, monospace"
fontSize: "12px"
fontWeight: 400
rounded:
none: "0px"
sm: "2px"
full: "9999px"
spacing:
hair: "2px"
xs: "6px"
sm: "8px"
md: "10px"
cell-x: "14px"
panel-gap: "14px"
form-x: "20px"
doc-y: "20px"
page-y: "24px"
doc-x: "24px"
page-right: "28px"
page-left: "36px"
preview-x: "22px"
components:
button-primary:
backgroundColor: "{colors.ink}"
textColor: "{colors.surface}"
typography: "{typography.body}"
rounded: "{rounded.sm}"
padding: "0 14px"
height: "32px"
button-primary-sm:
backgroundColor: "{colors.ink}"
textColor: "{colors.surface}"
typography: "{typography.workspace}"
rounded: "{rounded.sm}"
padding: "0 10px"
height: "28px"
button-outline:
backgroundColor: "{colors.surface}"
textColor: "{colors.fg}"
rounded: "{rounded.sm}"
padding: "0 14px"
height: "32px"
button-outline-hover:
backgroundColor: "{colors.chrome}"
button-file:
backgroundColor: "{colors.duck}"
textColor: "{colors.ink}"
typography: "{typography.workspace}"
rounded: "{rounded.none}"
padding: "0 16px"
height: "32px"
button-file-hover:
backgroundColor: "{colors.duck-hover}"
input:
backgroundColor: "{colors.surface}"
textColor: "{colors.fg}"
typography: "{typography.body}"
rounded: "{rounded.sm}"
padding: "0 10px"
height: "32px"
filter-input:
backgroundColor: "{colors.surface}"
textColor: "{colors.fg}"
typography: "{typography.body}"
rounded: "{rounded.none}"
padding: "0 10px"
height: "30px"
width: "240px"
badge:
backgroundColor: "{colors.chrome}"
textColor: "{colors.fg-3}"
rounded: "{rounded.sm}"
padding: "0 6px"
height: "20px"
badge-attention:
backgroundColor: "{colors.duck-tint}"
textColor: "{colors.duck-deep}"
title-bar:
backgroundColor: "{colors.title}"
textColor: "{colors.title-fg}"
height: "40px"
padding: "0 12px"
file-menu:
backgroundColor: "{colors.menu}"
textColor: "{colors.menu-fg}"
width: "230px"
file-menu-item-active:
backgroundColor: "{colors.menu-active}"
textColor: "{colors.title-fg}"
height: "38px"
padding: "0 18px"
ribbon-tab-row:
backgroundColor: "{colors.surface}"
height: "32px"
ribbon-command-band:
backgroundColor: "{colors.surface}"
height: "40px"
ribbon-command:
textColor: "{colors.fg}"
height: "28px"
padding: "0 8px"
tab-strip:
backgroundColor: "{colors.strip}"
height: "30px"
tab-active:
backgroundColor: "{colors.surface}"
textColor: "{colors.fg}"
pane-section:
padding: "10px 12px"
pane-item:
textColor: "{colors.fg-2}"
typography: "{typography.workspace}"
height: "28px"
padding: "0 12px"
pane-item-selected:
backgroundColor: "{colors.duck-selected}"
textColor: "{colors.fg}"
datagrid-header:
backgroundColor: "{colors.chrome}"
textColor: "{colors.fg-2}"
typography: "{typography.workspace}"
padding: "8px 14px"
datagrid-row:
backgroundColor: "{colors.surface}"
padding: "9px 14px"
datagrid-row-selected:
backgroundColor: "{colors.duck-selected}"
preview-aside:
backgroundColor: "{colors.surface}"
width: "400px"
padding: "24px 22px"
doc-body:
backgroundColor: "{colors.canvas}"
padding: "20px 24px"
doc-panel-heading:
backgroundColor: "{colors.surface}"
height: "40px"
padding: "6px 14px"
status-bar:
backgroundColor: "{colors.chrome}"
textColor: "{colors.fg-2}"
typography: "{typography.workspace}"
height: "26px"
padding: "0 12px"
message-bar:
backgroundColor: "{colors.warn-bg}"
textColor: "{colors.warn-fg}"
typography: "{typography.workspace}"
height: "36px"
padding: "4px 14px"
dialog-title-bar:
backgroundColor: "{colors.chrome}"
textColor: "{colors.fg}"
height: "40px"
---

# Design System: QuackUI

## Overview

**Creative North Star: "The Ledger Desk"**

QuackUI is one desktop document suite, not a site of pages. A dark title bar frames the window; File (a dark backstage menu) manages things; the workspace holds open documents as tabs in docked panes; commands live in one ribbon; a status bar states facts about the active document. The world is an office application built from warm stone paper, ink, and 1px rules, with one duck-yellow accent that does nothing but say _here_: the active tab, the active File page, the selection.

Density is a working tool's density: 12px workspace text, 11px labels, 13px body on File pages, tabular numerals everywhere numbers line up. Surfaces are flat and square; structure comes from rules and tone steps (canvas, surface, chrome, strip), never from cards floating on shadows. It refuses the SaaS sidebar-plus-cards dashboard.

Dark mode keeps the same shape: warm near-blacks step up from canvas to surface to chrome, text steps down to fg-muted hold at least 4.5:1 on every ground, hovered and selected included, field borders and fg-faint icons hold 3:1, and the title bar and File menu stay the darkest layer so the window keeps its frame.

**Key Characteristics:**

- Warm stone neutrals and ink (#1c1b18); one duck-yellow accent.
- Square corners (2px max on components, 0 on chrome) and 1px rules.
- Dark title bar and dark File menu frame a light working area.
- Ribbon, backstage File menu, docked panes and a status bar: Office-style desktop form.
- Inter Variable throughout, 11 to 24px, weights 400/500/600 (700 only for the wordmark and the contextual tab label).
- Flat: shadows only on menus, dialogs, the command palette and narrow-screen drawers.

## Colors

Warm stone paper and ink, with a single duck yellow held in reserve.

### Primary

- **Duck Yellow** (duck): the fill of the File button and the signed-in avatar; the 3px inset rule on the active File menu item and its icon colour.
- **Duck Rule** (duck-rule): the active-state rule. 2px inset top rule on every active tab (document tabs, pane tabs, dockview), 3px underline on the active ribbon tab, 2px left rule on a selected pane item, 1px inset outline on a selected grid row, the focus outline (2px), dockview sash and drop targets, warning/busy status dots.
- **Duck Ink** (duck-ink): the icon colour of a ribbon command flagged as the document's primary action (Run, Save); the text caret. Dark: #f2cf57.
- **Duck Deep** (duck-deep): accent-tinted text. Inline links on Home and panes, Start card icons, the contextual tab-group label, attention counts. Dark: #f5d766.
- **Duck Tint** (duck-tint): the contextual ribbon group ground, pressed ribbon commands, attention count chips, the duck badge. Dark: #3a3112.
- **Duck Selected** (duck-selected): the ground of a selected grid row or pane item. Dark: #2f2914.

### Neutral

- **Ink** (ink): primary buttons and the pressed segment of segmented toggles (Fit | Actual size). Remapped to #f3efe8 in dark, where `white` becomes #1f1d1a so ink buttons invert.
- **Canvas** (canvas): the window ground, File page main column, document body, dialog footers. Dark #161513.
- **Surface** (surface): white working surfaces: ribbon, panes, grids, panels, preview aside, active tabs, inputs. Dark #1f1d1a.
- **Chrome** (chrome): grid and table header rows, status bar, dialog title bar, neutral chips; also the hover ground. Dark #262421.
- **Strip** (strip): the 30px tab strips. Dark #1b1a17.
- **Line / Line Soft / Line Strip / Field** (line, line-soft, line-strip, field): structural borders; row and section dividers; tab dividers; form and toggle borders. Dark field #7d776f.
- **Foreground steps** (fg to fg-faint): fg for titles and selected text, fg-2 for secondary controls and headers, fg-3 for meta and sub lines, fg-4 for labels and quiet icons, fg-muted for placeholders, hints and disabled, fg-faint for decorative and disabled icons, never text. Dark fg-muted #9b958a, fg-faint #7d776f.
- **Title Bar** (title, title-fg, title-muted, title-field, title-line, title-badge, title-badge-fg): the 40px dark frame and its search field and role badge. Dark title #0f0e0d.
- **File Menu** (menu, menu-active, menu-line, menu-fg): the 230px dark backstage. Dark menu #1a1917.
- **Messages** (warn-*, ok, bad, info and their -bg): tinted ground plus its own ink, for alerts and badges.

The stone, red, emerald, amber and sky Tailwind scales are remapped under `.dark` so older report components follow the theme; new work uses the semantic tokens above.

### Charts

In dark, charts draw on the surface (#1f1d1a) with fg-3 text, fg-muted axes and outlines, and stone-200 gridlines; marks are separated by the surface colour, never white. Treemap labels are canvas ink with a halo in the tile's colour; other labels that can sit on a mark are fg with an ink outline. `chartTheme.ts` sets this for every preset under the author's own options. Legacy keeps its order and hue families, with lighter colours where it would fall below 4.5:1. `dark-contrast.test.ts` holds these and the token pairs to WCAG 2.2 AA; add new pairs there.

### Named Rules

**The Here Rule.** Duck yellow marks only where you are and what you chose: the active tab, the active File page, the selection, focus, and the File button. Everything else is stone and ink.

**The Ink Button Rule.** A page's main action is an ink button, not a yellow one. Yellow fill stays on the File button and the avatar.

**The Rule-Not-Fill Rule.** An active or selected state is shown with a 1 to 3px inset rule in duck-rule on a lighter ground, never by flooding the element in yellow.

## Typography

**Body Font:** Inter Variable (with Inter, ui-sans-serif, system-ui)
**Mono Font:** ui-monospace stack, for paths, SQL and identifiers.

**Character:** One neutral grotesque in a tight desktop ramp; hierarchy comes from size and 600 weight, never from a second family. Inter's `cv11` and `ss01` are on globally; tables, grids, status bars and `.tabular` use tabular numerals.

### Hierarchy

- **Page title** (600, 24px, 1.25): the File page h1.
- **Doc title** (600, 20px, 1.25): a document's header h1.
- **Preview title** (600, 18px, 1.375): the File preview aside heading.
- **Form title** (600, 15px): FormPanel headings.
- **Panel title** (600, 14px): DocPanel 40px heading rows.
- **Body** (400, 13px): File pages, dialogs, inputs, buttons, the File menu, alerts.
- **Meta** (400, 12.5px): preview rows, Start card descriptions.
- **Workspace** (400, 12px; 600 when active): ribbon, tabs, panes, status bar, grid headers, small buttons.
- **Section label** (600, 11px, 0.04em, uppercase, fg-4): PaneSection, PreviewSection and Properties section headings. Also 11px (no caps) for ribbon group labels, counts, badges and pane item trails.

### Named Rules

**The Two-Step Rule.** Workspace chrome is 12px, its labels 11px. Nothing in the docked workspace goes above 12px except document titles and report content.

**The Label-Is-The-Heading Rule.** The 11px uppercase label is a section's own heading inside a pane or preview; it is never a kicker set above another heading.

## Layout

**Window.** Top to bottom: title bar (40px), ribbon (32px tab row + 40px command band, workspace only), the workspace or File view, status bar (26px, workspace only). The title bar is a three-column grid `1fr minmax(0,520px) 1fr` so search stays at the window's centre; under 640px it becomes `auto 1fr auto` and search collapses to a 26px icon.

**Workspace.** Dockview manages desktop document and tool tabs in one grid. The default widths are 248px on the left and 280px on the right, with a 180px tray below the documents. Dragging a tool tab onto another pane adds it to that tab strip and selects it. The header menu also moves the active tool, including to an empty region. Dropping at an edge creates a new group. Initial sidebar widths are capped at a quarter of the workspace width; the user can resize each split. Every tab strip is 30px. Under 768px the dockview gives way to a static layout: side panes become drawers `min(300px, 85%)` wide over the document with a 25% black scrim, closed by default; the bottom pane is 30vh.

**File view.** A 230px dark File menu, then the File page: main column padded 24px top and bottom, 28px right, 36px left, with 14px between title block, filters and content. The page title row is a min 32px flex row with actions right-aligned and a 13px sub line 4px below (max-w-3xl). Filters sit in a 10px-gap row at 30px tall. Lists are a bordered DataGrid. A 400px preview aside (surface, 1px left rule) is padded 24px top and bottom and 22px sides, with 14px gaps. Narrow forms cap at max-w-3xl.

**Responsive.** Under 1280px the preview aside stacks under the list at full width with a top rule instead of a left one, and the page scrolls as one. Under 768px the File menu turns into a horizontal strip across the top (44px items, a 3px yellow underline on the active one, vertical dividers between groups), page padding drops to 16px sides and 20px top, and the preview aside pads 16px sides.

**Spacing rhythm.** 14px is the system's panel unit: page and panel gaps, grid cell insets (px-3.5), DocPanel heading inset, form field gaps. Inside panes it tightens to 12px insets: pane sections pad 10px by 12px and pane items are 28px rows inset 12px (16px per depth level). Documents pad 20px by 24px (16px sides on narrow). Grid rows are 9px by 14px with 16px column gaps; grid headers 8px by 14px. Dialogs pad 18px by 20px.

### Named Rules

**The Shared Frame Rule.** Every File page uses FilePage, every list DataGrid, every preview the Preview* parts, every document DocBody/DocHeader/DocPanel. New pages compose these rather than restating their padding.

## Elevation & Depth

Flat by default. Depth is carried by tone steps (canvas below surface, chrome for headers and the status bar, strip for tab rows) and 1px rules. Inset box-shadows are used only as rules (active tabs, selection outlines, focus), not as depth.

### Shadow Vocabulary

- **Menu** (`box-shadow: 0 6px 20px rgb(0 0 0 / 0.14)`): dropdown menus.
- **Toast** (`box-shadow: 0 6px 20px rgb(0 0 0 / 0.2)`): the transient editor notice.
- **Dialog** (`box-shadow: 0 24px 60px rgb(0 0 0 / 0.28)`): modal dialogs, over a 35% ink overlay.
- **Palette** (`box-shadow: 0 18px 48px rgb(0 0 0 / 0.2)`): the search/command palette.
- **Drawer** (`box-shadow: 0 8px 28px rgb(0 0 0 / 0.25)`): side panes as drawers under 768px.
- **Floating group** (`box-shadow: 0 8px 24px rgb(0 0 0 / 0.18)`): floating dockview groups.

### Named Rules

**The Only-What-Floats Rule.** A shadow means the thing is above the window: a menu, dialog, palette, drawer or floating group. Nothing that sits in the layout gets one.

## Shapes

Square. Tailwind's radius scale is pinned so `rounded-sm`, `-md` and `-lg` all resolve to 2px (`-xs` 1px, `-xl` 3px, `-2xl` 4px); window chrome (title bar, ribbon, tabs, File menu, grid, panes, status bar) has no radius at all. Every edge is a 1px rule. Circles appear only for the avatar, status dots (7 to 8px) and the unsaved dot. The logo keeps its own rounded tile (`logo.svg`, used for the favicon and on light grounds); the title bar uses the bare mark (`logo-mark.svg`).

## Components

### Buttons

Quiet desktop buttons, sized to the 12/13px text they carry.

- **Shape:** 2px corners.
- **Primary:** ink ground, white text, 32px tall with 14px sides (md) or 28px with 10px sides (sm); 500 weight; 14px icons, 6px gap.
- **Outline:** surface ground with a 1px field border; hover to the chrome ground. Used for the secondary actions beside a primary.
- **Ghost / Link / Danger:** ghost is fg-2 text on hover ground; link is underlined at a 2px offset; danger is the bad red.
- **Focus:** 2px duck-rule outline at 1px offset. **Disabled:** 45% opacity.
- **Segmented toggle:** Fit | Actual size uses a 1px field border and an ink pressed segment. Reading | Editing uses a title-bar border and a yellow pressed segment.

### Chips (Badges)

- **Style:** square-ish 20px chips, 11px 600 text, a tint and its own ink, no ring: neutral (chrome/fg-3), duck (tint/duck-deep), green, red, blue, amber.
- **Counts:** pane tab counts are 11px chips on chrome, or tint/duck-deep when they need attention.

### Cards / Containers

- **DocPanel / Card:** surface ground, 1px line border, no shadow; an optional 40px heading row (14px title, 14px inset, line-soft rule).
- **FormPanel:** surface, 1px line, 18px by 20px padding, 15px title, 14px between fields.
- **Start card (Home):** surface, 1px line, 16px padding, 26px duck-deep icon, 600 title and 12.5px fg-3 description; hover darkens the border to fg-faint.

### Inputs / Fields

- **Style:** 32px, surface ground, 1px field border, 2px corners, 13px text, fg-muted placeholder; list filters are 30px.
- **Focus:** border to fg-4 plus a 2px duck outline at 60%.
- **Labels:** 12px 500 fg-2 above the control, 4px gap; hints 12px fg-4.
- **Selects:** native selects in the same field class.

### Navigation

- **Title bar:** 40px dark, logo + wordmark (13px bold), quick-access 28px icon buttons behind a divider while editing, centred 520px search field (26px, title-field ground), role badge and the user.
- **Ribbon:** A 32px tab strip uses a neutral File button and a yellow underline on the active tab. Commands share a horizontally scrollable 40px band. Each has a 16px icon beside its label. Fine dividers separate command groups and inline counts. Reading and Editing occupy a segmented control in the dark title bar.
- **File menu:** 230px dark backstage with a Back card (1px menu-line border), 38px items (17px icons, 1.8 stroke), divided groups, active item on menu-active with a 3px duck inset rule and a duck icon, Sign out at the foot. Under 768px it becomes a horizontal 44px strip with a 3px bottom rule on the active item.
- **Tabs:** document and pane tabs share one 30px strip on the strip ground; the active tab is surface with a 2px duck-rule inset top rule and 600 text; inactive tabs are fg-3.

### Panes

- **PaneSection:** 10px by 12px, line-soft rule below, 11px uppercase label heading.
- **PaneItem:** 28px rows, 12px inset, 14px fg-4 icon, 11px trail; selected is duck-selected with a 2px duck-rule left rule and 600 text.

### DataGrid and DocTable (Signature)

A bordered surface table with a chrome header row (12px 600 fg-2, 8px by 14px) and line-soft row rules; rows are 9px by 14px with 16px column gaps; cells carry a main line and an optional 12px fg-3 second line. The selected row is duck-selected with a 1px duck-rule inset outline; keyboard focus is a 2px inset outline. Arrow keys move selection, Enter or double-click opens.

### Preview aside

400px surface aside: 18px title with a badge, a 13px meta line, a wrap of buttons (primary first), then PreviewSections ruled by line-soft with 11px uppercase labels and 12.5px key/value rows.

### Status bar

26px on chrome with a top line rule, 12px fg-2, 16px gaps; facts carry 7px tone dots (ok, duck-rule for warn and busy, bad, fg-4 for info). Pages add the Fit | Actual size toggle and a right-aligned tabular zoom percentage.

### Alerts

Alerts are bordered tint blocks (error, warning, info) with a 16px icon and an optional bold first line.

### Dialogs

A square surface box with a 1px fg-faint border and the dialog shadow: 40px chrome title bar (13px 600) with a close button, an 18px by 20px body, and a footer of right-aligned actions on the canvas ground ruled off by line-soft.

## Do's and Don'ts

### Do:

- **Do** use the semantic tokens (canvas, surface, chrome, strip, line, fg-*) for new work; reach for the stone scale only inside existing report components.
- **Do** mark active and selected states with a duck-rule inset rule: 2px top on tabs, 3px under the active ribbon tab and beside the active File item, 2px left on pane items, 1px around a selected grid row.
- **Do** make the page's main action an ink primary button, with outline buttons beside it.
- **Do** build File pages from FilePage, DataGrid and the Preview parts, and documents from DocBody, DocHeader and DocPanel, so padding stays 24/28/24/36 on pages and 20 by 24 in documents.
- **Do** keep workspace chrome at 12px, labels at 11px, and set every column of numbers in tabular numerals.
- **Do** use Lucide icons at 1.5 to 1.8 stroke: 26px in big ribbon commands and Start cards, 17px in the File menu, 13 to 15px elsewhere.
- **Do** stack the preview under the list below 1280px and turn the File menu into a top strip and side panes into drawers below 768px.

### Don't:

- **Don't** fill buttons, panels or banners with duck yellow; the yellow fill is for the File button and the avatar only.
- **Don't** round corners past 2px or add a radius to window chrome.
- **Don't** put a shadow on anything that sits in the layout; only menus, dialogs, the palette, drawers and floating groups float.
- **Don't** build the SaaS sidebar-plus-cards dashboard: management lives in File, open work lives in tabs.
- **Don't** add a second typeface or a heading above 24px in the app chrome.
- **Don't** set an 11px uppercase label above a heading as a kicker; it is only ever the section's own heading.
- **Don't** hard-code hex values in components; add or reuse a token so dark mode follows.
