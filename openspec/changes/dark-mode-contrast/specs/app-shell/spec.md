## ADDED Requirements

### Requirement: Dark theme contrast
In the dark theme, text SHALL have a contrast of at least 4.5:1 against the ground it is drawn on, including placeholders, hints, empty states and text on hovered or selected rows. Icons that carry meaning, focus indicators and the borders that identify form controls SHALL have at least 3:1, also while hovered. Disabled controls, decorative rules and decorative icons are exempt.

#### Scenario: Hint and placeholder text
- **WHEN** a user in the dark theme views a field's placeholder, a menu hint or a list's empty state
- **THEN** that text has a contrast of at least 4.5:1 against its ground, including while its row is hovered or selected

#### Scenario: Form control
- **WHEN** a user in the dark theme views a text field, select or outline button
- **THEN** its border has a contrast of at least 3:1 against its fill, including the fill while hovered

#### Scenario: Keyboard focus
- **WHEN** a user in the dark theme moves by keyboard through a menu, the ribbon or a form
- **THEN** the focused item has an indicator with at least 3:1 contrast against its ground

#### Scenario: Light theme unchanged
- **WHEN** a user in the light theme views the app, or anyone prints a report
- **THEN** its colours are the same as before this requirement
