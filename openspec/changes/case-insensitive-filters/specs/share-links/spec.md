# Spec Delta

## MODIFIED Requirements

### Requirement: Prompt answers of a link
A link SHALL keep the prompt answers given when it was created, including prompts cleared, and views SHALL use them, with defaults for other prompts. Answers that don't fit the saved report, or a required prompt without answer or default, SHALL be refused with 400 at creation. While the saved report no longer accepts a kept answer, the link SHALL answer as unknown rather than show more than was shared.

#### Scenario: Fixed answer
- **WHEN** a link is created with Year answered 2024 and the default is 2023
- **THEN** its views show 2024, and a relative period answer moves with the date

#### Scenario: Cleared prompt
- **WHEN** a link is created with an optional prompt cleared that has a default
- **THEN** its views are not filtered by the default

#### Scenario: Prompt changed
- **WHEN** an editor changes the field or operator of an answered prompt, such as from is to is not
- **THEN** the link answers 404, and its list entry says the report's prompts changed

#### Scenario: Case setting changed
- **WHEN** an editor makes an answered "contains" prompt ignore case, or match case again
- **THEN** the link answers 404, and its list entry says the report's prompts changed

#### Scenario: Link made before case settings
- **WHEN** a link was created before this change with an answered "contains" prompt that still has no case setting
- **THEN** the link keeps answering, matching case-sensitively

#### Scenario: Prompt removed
- **WHEN** an editor removes an answered prompt and saves
- **THEN** the link answers 404, and its list entry says the report's prompts changed
