## 1. Viewer

- [x] 1.1 `ReportLayoutView`:
  - Free-form scales to fit (0.5–1) inside a clipped box, scrolls below half size, and never scales up.
  - Fit / Actual size toggle.
  - Grid stacks below 768px.
- [x] 1.2 Web tests: replace the free-form stacking test; free-form keeps positions; grid stacks on a phone; the toggle.
- [x] 1.3 e2e in a real browser, on the viewer and a run page:
  - 1920 wide → 100%.
  - About 1000 wide → fits at under 100% without sideways scroll.
  - 400 wide → 50% with sideways scroll; Actual size → 100%, and drilling works.
- [x] 1.4 Lint, typecheck, `scripts/test.sh`, `scripts/e2e.sh`, `scripts/smoke.sh`.
