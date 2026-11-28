# Spec Delta

## ADDED Requirements

### Requirement: Tabbed reports in deliveries
Delivered files SHALL hold tabs, sections, text and images as run export does, under the same recipient protection. A link-only message SHALL carry no tab content, section value, text or image.

#### Scenario: Restricted recipient
- **WHEN** a sectioned report on a row-secured model goes to a recipient allowed only a link
- **THEN** the message names no section value and attaches nothing
