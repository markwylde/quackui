---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: []
---

# Desktop shell (whole signed-in app)

Scope: every signed-in screen plus sign-in. Mode: Operate. Build path: code-led. The locked sketch the build matches is the approved V2 journeys prototype (canvas "QuackUI desktop — journeys prototype", Version 2 page). Spec: openspec/changes/desktop-shell.

## Direction contract

THESIS: QuackUI is one desktop document suite, not a site of pages. File manages things, the workspace holds open documents, and commands live in one ribbon. It refuses the SaaS sidebar-plus-cards dashboard.

OWN-WORLD:
- Warm stone neutrals and ink #1C1B18.
- A single duck-yellow accent: #F5C518 fill, #E2B21A rule. It is used only for the active tab rule, the primary action and selection.
- Dark title bar #1F1E1B; File menu #2B2A26.
- Square corners (2px max) and 1px rules. No shadows except on menus and dialogs.
- 12px workspace text, 11px labels, tabular numerals.
- Lucide icons at 1.5 stroke.

STORY: A user signs in and lands on File › Home, where they see what needs attention and what they opened last. They open a report as a tab, then read it or edit it with Fields and Properties docked beside it. They run it, which opens a live run tab. They go back to File to manage models, sources, runs and users without losing open work.

FIRST VIEWPORT:
- 40px dark title bar: logo, quick access in Editing, centred 520px search, role badge, user.
- 32px ribbon tab row: yellow File button, tabs with a 3px #E2B21A underline when active, and the tinted contextual group; Reading|Editing on the right.
- 92px command band: groups of 66px tall icon-over-label buttons or stacks of 22px small commands, each group labelled at the bottom in 11px.
- 36px message bar.
- Dockview area: left 248px, centre document, right 280px, bottom 160px. Every tab strip is 30px with a 2px yellow top rule when active.
- 26px status bar.
- In File: the title bar, a 230px dark File menu (38px items, 3px yellow inset rule when active, and a Back card at the top), and a page padded 24px top and bottom, 36px left and 28px right. The page has a 24px h1 with a sub line and actions aligned right, then filters at 30px tall, a bordered grid list with 9px×14px rows, and a 400px white preview padded 20px×22px.

FORM: Office-style desktop suite (ribbon, backstage and docked panes). seed: none (pinned). The pinning brief was "make it feel like an office desktop suite… ribbon, File backstage, dockview", and the V2 prototype was approved with "i think in general this is all good. let's get it done."

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
