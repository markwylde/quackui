# Proposal

## Why

When blocks overlap, the fixed header of a lower table is drawn over the block above it, so a block's parts sit on different layers (issue #87).

## What Changes

- Each block is drawn as one layer: everything in a lower block, including fixed headers, is behind the block above it. This applies in Editing, Reading and report runs, in every layout and section.
- The floating message while dragging a field or header (a refusal, or "Remove …") stays above all blocks.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `reports`: overlapping blocks stack as whole objects.

## Impact

`apps/web/src/components/report/canvas/Canvas.tsx` and `ReportLayout.tsx`. No data, API or schema change. The block order itself (Bring to front, Send to back) is unchanged. Print and PDF are unaffected: `PrintLayout` draws blocks without fixed headers or any inner z-index.
