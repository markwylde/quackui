# Spec Delta

## ADDED Requirements

### Requirement: Folded charts in deliveries
Rows a delivery shows from a chart's result SHALL include its "Other" rows, with "Other" in the folded field, and combining categories or series into "Other" SHALL NOT be reported as incomplete data.

#### Scenario: Top 10 products delivered
- **WHEN** a scheduled run delivers a bar chart with Max categories 10 over 50 products
- **THEN** the message's rows are the 10 products and a row reading "Other" with the other 40 combined, with no incomplete-data notice
