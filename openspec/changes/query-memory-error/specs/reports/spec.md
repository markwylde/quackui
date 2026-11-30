# Spec Delta

## ADDED Requirements

### Requirement: Block memory limit problem
A block whose query reached its memory limit SHALL say so in place, naming the limit, without affecting other blocks. It SHALL NOT offer a retry, as the same query would fail again.

#### Scenario: Memory limit reached
- **WHEN** one block's query reaches its memory limit and the report's other queries work
- **THEN** that block says the query needs more memory than the limit, naming it, and the other blocks show data
