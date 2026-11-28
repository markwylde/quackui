# Spec Delta

## ADDED Requirements

### Requirement: Conditional formatting commands
Browser commands SHALL read, set, reorder and clear highlight rules and colour scales with the editor's validation, permissions and undo. Rendered table inspection SHALL report each shown cell's matched rule and tone.

#### Scenario: Verify a highlight
- **WHEN** an agent adds a rule and inspects the rendered table
- **THEN** it can tell which cells matched the rule
