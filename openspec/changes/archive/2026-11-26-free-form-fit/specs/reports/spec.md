## MODIFIED Requirements

### Requirement: Layout on narrow screens
A free-form report SHALL keep its layout at every width. When its page is wider than the space available, the viewer SHALL scale the page down to fit, to no less than half size, and SHALL scroll sideways below that. It SHALL never scale up. While scaled, an Actual size control SHALL show the page at 100% with sideways scrolling, and Fit SHALL return to the scaled view. A grid report SHALL stack its blocks in reading order (top to bottom, then left to right) below 768px wide.

#### Scenario: Free-form on a phone
- **WHEN** a viewer opens a free-form report with two side-by-side blocks in a 400px-wide window
- **THEN** both blocks stay side by side at half size, and the page scrolls sideways

#### Scenario: Free-form on a small laptop
- **WHEN** the same report is shown in an 896px-wide space
- **THEN** the page is drawn at 80% so it fits without scrolling

#### Scenario: Actual size
- **WHEN** a viewer on a 400px-wide screen chooses Actual size
- **THEN** the page is shown at 100%, scrolls sideways, and drilling a value works

#### Scenario: Phone
- **WHEN** a viewer opens a grid report with two side-by-side blocks in a 400px-wide window
- **THEN** the left block shows above the right one, each the full width
