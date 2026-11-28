## Decisions

**D1. Scale with a CSS transform.**
- The free-form page is drawn at its real size (1120px wide, block positions in px) inside a wrapper sized to the scaled box. The page uses `transform: scale(s)` from the top-left corner.
- The scale is `s = clamp(width / 1120, 0.5, 1)`, where `width` is the container's width from a ResizeObserver. When the width is unknown (0, for example on a server render or in tests without layout), `s = 1`.
- **Why a transform:**
  - Charts, tables and crosstabs keep their saved proportions, which is what the editor shows.
  - Re-laying-out at a smaller width would change wrapping and how many rows fit.
  - Clicks, drill links and tooltips keep working, because transforms map pointer events.

**D2. Floor at half size.**
- Below half size, 11px text becomes unreadable, so the page stops shrinking and the wrapper scrolls sideways.
- No upscaling: on wide screens the page keeps its designed size rather than enlarging text.

**D3. Contained overflow.**
- The outer box scrolls sideways (`overflow-x: auto`).
- Inside it, a clip box is sized exactly `1120·s × height·s` with `overflow: hidden`.
- The full-size page is positioned at its top-left corner and scaled inside the clip box. The transformed page therefore never adds scroll area: at 80% the scroll width equals the container width, and content after the report (such as a run's SQL and log) starts right below the scaled height.

**D4. Actual size.**
- When `s < 1`, a small "Fit | Actual size" toggle appears above the page.
- The choice lasts only while the page is open.

**D5. Grid only stacks.** `useNarrow` now applies only in grid mode.
