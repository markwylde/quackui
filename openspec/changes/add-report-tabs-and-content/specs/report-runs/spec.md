# Spec Delta

## ADDED Requirements

### Requirement: Runs of tabs and sections
A run SHALL execute the set-up data blocks of every tab and record results so its document can show tabs and sections as run. Text and image blocks SHALL not be executed, logged as not set up, or counted when judging run status; a report with no set-up data block SHALL still fail with `nothing_to_run`. The run document SHALL show the text and images as run.

#### Scenario: Run a tabbed report
- **WHEN** a two-tab report with a sectioned tab and a text block is run and the text is later edited
- **THEN** the run shows both tabs, the sections as recorded and the original text

#### Scenario: Only content
- **WHEN** a report holding only text and images is run
- **THEN** the run fails with `nothing_to_run`

### Requirement: Omitted section results
When a run does not keep a sectioned block's rows because of its storage budget, it SHALL show that block as not kept and SHALL warn that the tab's section list may be incomplete.

#### Scenario: Budget exceeded
- **WHEN** one sectioned block's rows are dropped
- **THEN** the run's tab warns that sections may be missing

### Requirement: Recorded section limits
A run SHALL record which sections each block's Max rows cut, and its document SHALL show the same notes as the viewer would.

#### Scenario: Reopen a run
- **WHEN** a run whose top 3 table was cut for North is reopened
- **THEN** North's table says it was cut and other sections don't
