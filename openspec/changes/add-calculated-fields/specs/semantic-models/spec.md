# Spec Delta

## ADDED Requirements

### Requirement: Model calculations
Admins SHALL be able to add, edit and remove calculations in a model draft. Calculations SHALL be saved and versioned with the model, keep their ids across versions, and appear in the field tree marked as calculated. Saving SHALL reject invalid or broken calculations with problems naming each one. Others MAY see a model calculation's formula but not change it. Existing models SHALL read as having none.

#### Scenario: Referenced measure removed
- **WHEN** an admin removes a measure that a calculation uses and saves
- **THEN** the save is rejected naming the calculation and the missing measure

### Requirement: Calculations survive source changes
Re-inference and merging of concurrent model edits SHALL preserve calculations and their ids. A calculation broken by a source or field change SHALL be flagged for repair, and SHALL not be removed automatically.

#### Scenario: Column renamed
- **WHEN** a column is renamed and the admin rebinds the existing field to the new column
- **THEN** calculations using that field are valid again without editing their formulas

### Requirement: Calculation write protection
A client that does not declare support for calculations SHALL not be able to save a model that has them or adds them. The API SHALL answer 409 `unsupported_write_features` and leave the model unchanged.

#### Scenario: Outdated model editor
- **WHEN** a model editor loaded before this feature saves a model that has calculations
- **THEN** the save is refused and the calculations remain
