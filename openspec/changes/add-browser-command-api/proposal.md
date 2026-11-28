# Proposal

## Why

Browser agents can share a user's tab, but inferring document state and reproducing canvas gestures makes report design fragile. QuackUI can expose the same workspace actions and their outcomes directly to page JavaScript.

## What Changes

- Publish a versioned, self-describing window.quack command API across the web app.
- Cover every user-facing workflow, including authentication, navigation, administration, source and model management, interactive report authoring and reading, queries, runs and schedules.
- Share live drafts, selection, undo history, permissions, confirmations and persistence rules with the visible interface.
- Provide structured inspection, command results and errors so agents can discover valid inputs and verify each outcome.
- Make report and model transitions awaitable, describe the report authoring contract in help, and expose atomic draft edits and rendered table measurements.

## Capabilities

### New Capabilities

- `browser-commands` provides discovery and programmatic control of the live QuackUI tab.

### Modified Capabilities

## Impact

The web shell, editors, file pages and API client supply command handlers. Browser and component tests cover parity with human interactions. The public interface is available to tools capable of evaluating JavaScript in the page context.
