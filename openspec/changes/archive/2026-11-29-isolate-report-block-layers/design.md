# Design

## Context

Blocks are absolutely positioned siblings without a z-index, so they paint in block order. They are not stacking contexts, so a fixed header's `z-10` (`TableView`, `CrosstabView`), the canvas drop highlights and any other inner z-index compete across the whole page. The same happens in `ReportLayoutView`, which draws reports, runs and sections.

## Goals / Non-Goals

**Goals:** no part of a block escapes its block's layer, whatever z-index it uses.

**Non-Goals:**
- Changing which block is in front, or raising a selected block or its resize handles.
- Print and PDF. `PrintLayout` has no fixed headers or inner z-index, so its blocks are already whole; it orders overlapping blocks by reading order, which is a separate question.

## Decisions

**`isolation: isolate` on each block wrapper.** It creates a stacking context without taking part in z-order, so block order keeps deciding. A z-index per block was rejected: it has to be kept in step with block order and competes with the ghost and guides drawn after the blocks. Removing `z-10` from headers was rejected: it only fixes today's culprit.

**Apply it in all `ReportLayoutView` branches and the canvas frame**, including grid and stack, so block content has one rule everywhere.

**Draw the floating drag message beside the block's frame, in page coordinates** (the block's position plus the existing frame-relative, zoom-adjusted point; still pointer-transparent and a status). It can extend past its block, and feedback must not be covered by the block above. The insertion bar and drop highlights (with their "Replace …" labels) mark places in the block, so they stay on its layer. Raising the whole hovered block was rejected: it would cover blocks that are also drop targets.

**The drop ghost and alignment guides stay after the blocks in the page**, so they draw above whole blocks, where before a fixed header could cover them.

## Risks / Trade-offs

- [Something that must float over other blocks would be trapped] → chart tooltips are confined to their chart, and menus and dialogs are in portals or fixed outside blocks; only the drag message was affected.
