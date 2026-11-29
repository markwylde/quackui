# Tasks

## 1. Builder

- [x] 1.1 Draw the role buttons of original and template charts in one row in an isolated overlay layer in `BlockFrame`, outside the scrolling body
- [x] 1.2 Draw the drop marker of a role button (both chart kinds) relative to the frame, above the layer
- [x] 1.3 Move the body's pointer-down handling to the wrapper, so buttons still apply a value being typed

## 2. Tests

- [x] 2.1 Unit tests: the buttons are outside the scrolling body and don't show unselected; selection, drops, refusals and the role chooser still work; a role marker is in the frame
- [x] 2.2 E2E: plot and data size and position are the same unselected, selected, while dragging and after, for an original and a template chart; the buttons stay in place when the data scrolls and within one row in a narrow block; the plot below takes a drop; Reading has no role buttons
- [x] 2.3 Screenshots in light and dark
