## ADDED Requirements

### Requirement: Exact number values in report filters
Report filters, block filters, prompt defaults and prompt answers on number fields SHALL accept the number strings the query engine accepts and keep them unchanged. The filter and prompt inputs SHALL keep all the digits of a typed plain decimal of more than 15 significant digits. Drill SHALL filter by the values exactly as the result returned them.

#### Scenario: Large id typed into a filter
- **WHEN** a user filters a number dimension equal to 9007199254740993 in the filter editor
- **THEN** the filter keeps 9007199254740993, also when reopened, and blocks show only that value

#### Scenario: Shared large answer
- **WHEN** a viewer answers a number prompt with 9007199254740993 and another user opens the URL
- **THEN** that user sees the report filtered by 9007199254740993 exactly

#### Scenario: Drilling into a large integer
- **WHEN** a viewer drills into 9007199254740993 of a number level
- **THEN** the block shows the next level for 9007199254740993 only
