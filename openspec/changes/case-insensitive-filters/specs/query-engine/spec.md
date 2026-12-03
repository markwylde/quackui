# Spec Delta

## ADDED Requirements

### Requirement: Case-insensitive text filters
A `contains` or `starts_with` filter MAY set `ignoreCase`. With it true, the filter SHALL test for the value as a literal substring or prefix after lower-casing both the field's text and the value, without folding accents or expanding characters. False SHALL mean the same as absent on any operator: case-sensitive. A true `ignoreCase` on any other operator SHALL be refused. The value SHALL still be bound as a parameter, and filters whose effective setting differs SHALL not share a cached result.

#### Scenario: Contains ignoring case
- **WHEN** a query filters brand `contains` "abc" with `ignoreCase` and the data has "ABC Toys" and "Xabcy"
- **THEN** both brands are returned

#### Scenario: Starts with ignoring case
- **WHEN** a query filters brand `starts_with` "AB" with `ignoreCase` and the data has "abc Toys" and "Cab"
- **THEN** only "abc Toys" is returned

#### Scenario: Unflagged filter stays case-sensitive
- **WHEN** a query filters brand `contains` "abc" without `ignoreCase` and the data has only "ABC Toys"
- **THEN** no rows are returned

#### Scenario: Accents are not folded
- **WHEN** a query filters name `contains` "É" with `ignoreCase` and the data has "café" and "cafe"
- **THEN** only "café" is returned

#### Scenario: Characters are not expanded
- **WHEN** a query filters street `contains` "STRASSE" with `ignoreCase` and the data has "Hauptstraße"
- **THEN** no rows are returned

#### Scenario: Nulls and non-text columns
- **WHEN** a text dimension over a numeric column is filtered `starts_with` "1a" with `ignoreCase` and some rows are null
- **THEN** the text of the value is compared and null rows are excluded

#### Scenario: False is the same as absent
- **WHEN** a query filters brand `eq` "abc" with `ignoreCase` false
- **THEN** it runs as the same query without the flag

#### Scenario: Pattern characters are literal
- **WHEN** a query filters name `contains` "%" with `ignoreCase`
- **THEN** only names holding a percent sign are returned

#### Scenario: Flag on another operator
- **WHEN** a query filters brand `eq` "abc" with `ignoreCase` true
- **THEN** the API answers 400 `invalid_query` naming the field

#### Scenario: Separate cache entries
- **WHEN** the same `contains` query is run with and without `ignoreCase`
- **THEN** each run returns its own rows
