# Proposal

## Why

`contains` and `starts_with` filters compare text case-sensitively, so a search for `abc` misses `ABC` (issue #50). People typing a search term rarely know or care how the data is capitalised.

## What Changes

- A filter gains an optional `ignoreCase` flag. With it, `contains` and `starts_with` match regardless of letter case.
- A filter without the flag keeps today's case-sensitive behaviour, so saved reports, API callers and share links return the same rows as before. Nothing is migrated.
- The filter editor shows a "Match case" checkbox for `contains` and `starts_with`. A filter newly given one of those conditions starts with the box clear (ignoring case); a saved filter without the flag shows it ticked.
- A prompt keeps its filter's case setting when the viewer answers it.
- Filter descriptions (filter chips, export and print information) say when a filter ignores case.
- `ignoreCase: true` on any other operator is refused, not silently ignored; `false` means the same as leaving it out.
- A client that does not declare the new `caseInsensitiveFilters` write feature cannot save a report that uses the flag, or save over one, so an outdated editor tab cannot silently drop it.
- A share link whose answered prompt later changes its case setting stops answering, as it does when the prompt's field or operator changes.

Out of scope: case-insensitive `eq`, `in` and the other operators; conditional-formatting rules; row-security rules; the `contains()` calculation function; accent-insensitive matching.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `query-engine`: filters accept `ignoreCase` on `contains` and `starts_with`.
- `reports`: the filter editor's "Match case" choice, its default for new filters, prompts, filter descriptions and write protection.
- `share-links`: a kept prompt answer is refused once the prompt's case setting changes.

## Impact

- `packages/shared`: `FilterSchema` (also used by report filters, block filters and browser commands).
- `packages/query`: normalisation (cache key), validation and SQL rendering of text filters.
- `packages/report`: filter validation, the filters a report sends, filter descriptions.
- `apps/web`: filter dialog and filter chips.
- `apps/api`: write-feature check (through the shared feature list) and the share-link prompt signature.
- No migration, no new dependency. Old clients that omit the flag behave as before.
