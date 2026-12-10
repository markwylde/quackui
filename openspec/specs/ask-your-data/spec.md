# ask-your-data Specification

## Purpose

Turns a plain-language question about a model into a validated, editable report, using a configured AI provider that sees only the model metadata the asker may see.

## Requirements

### Requirement: Provider configuration
The AI provider SHALL be set by environment: `QUACKUI_AI_PROVIDER` (`anthropic` or `openai`), `QUACKUI_AI_MODEL` (default `claude-opus-5-5` for `anthropic`, required for `openai`), an API key from `QUACKUI_AI_API_KEY` or the file in `QUACKUI_AI_API_KEY_FILE`, `QUACKUI_AI_BASE_URL` and `QUACKUI_AI_TIMEOUT_S` (per attempt, default 60). With no provider set, asking SHALL be off. A wrong or incomplete setting SHALL stop startup with a message naming it.

#### Scenario: Not configured
- **WHEN** `QUACKUI_AI_PROVIDER` is unset
- **THEN** `GET /api/ask` answers `{ "available": false }`, asking answers 503 `ai_unavailable`, and the web app shows no Ask your data entry

#### Scenario: Unknown provider
- **WHEN** `QUACKUI_AI_PROVIDER=gemini` is set
- **THEN** the API does not start and logs that the provider must be `anthropic` or `openai`

#### Scenario: Missing model name
- **WHEN** `QUACKUI_AI_PROVIDER=openai` is set without `QUACKUI_AI_MODEL`
- **THEN** the API does not start and logs that `QUACKUI_AI_MODEL` is required

#### Scenario: Anthropic without a key
- **WHEN** the provider is `anthropic` and neither `QUACKUI_AI_API_KEY` nor `QUACKUI_AI_API_KEY_FILE` is set
- **THEN** the API does not start and logs that an API key is required

#### Scenario: Key file
- **WHEN** `QUACKUI_AI_API_KEY_FILE` names a file holding a key followed by a newline
- **THEN** the trimmed contents are used as the key; a missing or empty file, or setting both key variables, stops startup with a message naming the variable

#### Scenario: OpenAI-compatible local server
- **WHEN** the provider is `openai` with `QUACKUI_AI_BASE_URL=http://ollama:11434/v1` and no key
- **THEN** the API starts and sends questions to that server's chat completions endpoint without an authorization header

#### Scenario: OpenAI without key or server
- **WHEN** the provider is `openai` with neither a key nor `QUACKUI_AI_BASE_URL`
- **THEN** the API does not start and logs that a key or a base URL is required

### Requirement: Who may ask
Asking SHALL need the editor or admin role and a model the asker can use; an API token SHALL need `reports:write`. A model the asker cannot use, or a malformed model id, SHALL answer 404 as an unknown model does. `GET /api/ask` SHALL be open to any signed-in user and to tokens with `reports:read`.

#### Scenario: Viewer
- **WHEN** a viewer posts a question
- **THEN** the answer is 403 and the provider is not called

#### Scenario: Model not granted
- **WHEN** an editor asks about a model shared with no group they are in
- **THEN** the answer is 404 `Model not found` and the provider is not called

#### Scenario: Read-only token
- **WHEN** an editor's API token with only `reports:read` posts a question
- **THEN** the answer is 403 naming the `reports:write` scope

### Requirement: Question limits
A question SHALL be 1 to 1000 characters after trimming. Each user SHALL be limited to 20 accepted questions in any 10 minutes, counted when the question is accepted and once however many provider attempts it takes; past that the answer SHALL be 429 with `Retry-After`.

#### Scenario: Empty question
- **WHEN** an editor asks a question of only spaces
- **THEN** the answer is 400 and the provider is not called

#### Scenario: Long question
- **WHEN** an editor asks a question of 1001 characters after trimming
- **THEN** the answer is 400 and the provider is not called

#### Scenario: Too many questions
- **WHEN** an editor asks a 21st question within 10 minutes
- **THEN** the answer is 429 with a `Retry-After` header and the provider is not called

### Requirement: Model must be runnable
Before calling the provider, the model SHALL be checked as a query would be; a model whose sources are not ready or that needs review SHALL answer with the same 409 a query gets, without calling the provider.

#### Scenario: Model needs review
- **WHEN** an editor asks about a model that is `needs_review`
- **THEN** the answer is 409 `model_needs_review` and the provider is not called

### Requirement: What the provider sees
The provider SHALL receive only the question, today's date (UTC), the model's name and description, its tables' labels and descriptions, and for each field the asker may see in full its id, label, role, kind, table, folder and, for measures, aggregation. It SHALL NOT receive fields hidden or masked from the asker, calculations over them, data values, SQL, other models, row rules or the asker's identity.

#### Scenario: Masked field withheld
- **WHEN** an editor for whom Salary is masked asks "average salary by department"
- **THEN** the request sent to the provider does not mention the Salary field's id or label

#### Scenario: Hidden field withheld
- **WHEN** an editor for whom Cost is hidden asks a question
- **THEN** neither Cost nor a model calculation over Cost appears in the request sent to the provider

#### Scenario: No data values
- **WHEN** any question is asked
- **THEN** no value read from the model's data appears in the request sent to the provider

### Requirement: Answer plan
The provider SHALL be asked for a plan naming a visual (table, chart with a column, bar, line or pie type, crosstab or KPI), a title, a one-line explanation, fields, filters (with optional ignore-case for text matches), sort, an optional limit and up to 5 report calculations, or for a reason the question can't be answered from the model.

#### Scenario: Unanswerable
- **WHEN** the provider says the model has nothing about the weather
- **THEN** the answer is 422 `ai_unanswerable` with that reason and no report is proposed

### Requirement: Plans are validated
A plan SHALL become a report definition with one tab and one data block, validated as a saved report is against the model minus fields hidden or masked from the asker, then compiled to SQL as the asker. Fields that don't fit the visual, an incomplete block and more than 5 calculations SHALL be problems, never dropped silently. A failing plan SHALL be sent back with its problems, at most twice; a third failure SHALL answer 422 `ai_invalid` with the last problems.

#### Scenario: Repaired plan
- **WHEN** the first plan names a field id that isn't in the model and the second plan is valid
- **THEN** the answer is the second plan's report, with `attempts` 2

#### Scenario: Never valid
- **WHEN** three plans in a row name unknown fields
- **THEN** the answer is 422 `ai_invalid` listing the last plan's problems

#### Scenario: Hidden or masked field guessed
- **WHEN** a plan names the id of a field hidden or masked from the asker, as a field or in a filter
- **THEN** it fails as an unknown field, and the problem sent back to the provider names only the id the plan used

#### Scenario: Too many fields for the visual
- **WHEN** a plan asks for a pie chart with two category dimensions
- **THEN** it fails validation with a problem saying a pie chart takes one category, rather than keeping one of them

#### Scenario: Incomplete block
- **WHEN** a plan asks for a chart with no measure
- **THEN** it fails validation as incomplete and is sent back for repair

### Requirement: Repair messages reveal nothing new
Problems sent back to the provider SHALL use only ids and labels already in the request and fixed texts; when compiling the query fails, the provider SHALL be told only that the fields can't be queried together, never the query engine's message.

#### Scenario: Compile refusal
- **WHEN** a valid-looking plan is refused while compiling because of row security on a table
- **THEN** the repair message says the chosen fields can't be queried together and does not name the table

### Requirement: Provider failures
A provider that times out, errors, declines the request or answers with something that is not a plan SHALL answer 502 `ai_failed` with a fixed message that does not include the API key or the provider's raw response.

#### Scenario: Timeout
- **WHEN** the provider does not answer within `QUACKUI_AI_TIMEOUT_S`
- **THEN** the answer is 502 `ai_failed` saying the provider did not answer in time

#### Scenario: Bad key
- **WHEN** the provider answers 401
- **THEN** the answer is 502 `ai_failed` saying the provider refused the request, and the key is not logged

#### Scenario: Not a plan
- **WHEN** the provider answers with text that is not valid JSON for a plan
- **THEN** the answer is 502 `ai_failed`

### Requirement: Long questions are not cut off
The ask route SHALL stay open for as long as its attempts may take, through the API and the web server's proxy, and SHALL stop calling the provider when the client disconnects.

#### Scenario: Slow provider
- **WHEN** the provider takes 40 seconds to answer through the web app
- **THEN** the answer arrives and no proxy or server idle timeout ends the request first

### Requirement: Interpretation
An answer SHALL return the report definition with the model version it was validated against, plus what was chosen in words: the visual, each field with its label and role, each filter as report filters are described elsewhere, each calculation with its label, role and formula using field labels, and the provider's title and explanation.

#### Scenario: Filter in words
- **WHEN** a plan filters Region equal to "North" and Order date in the last 3 months
- **THEN** the interpretation lists "Region is North" and "Order date in Last 3 months"

#### Scenario: Calculation shown
- **WHEN** a plan adds a measure calculation "Margin %" with formula `[Profit] / [Revenue]`
- **THEN** the interpretation lists Margin % as a measure with that formula, using field labels in place of ids

#### Scenario: Calculation label taken by a withheld field
- **WHEN** a plan adds a calculation labelled like a field hidden from the asker
- **THEN** the calculation gets a distinct label such as "Cost (2)", so creating the report doesn't fail or reveal the hidden field

### Requirement: Ask panel
File › New SHALL show an Ask your data panel when asking is available: model, question and Ask. While asking it SHALL show progress and allow cancelling. An answer SHALL show the interpretation beside a preview of the block run as the asker, and errors SHALL show their message with the question kept.

#### Scenario: Preview respects row security
- **WHEN** an editor limited to the North region asks for revenue by region
- **THEN** the preview shows only North

#### Scenario: Ask again
- **WHEN** the asker edits the question and asks again
- **THEN** the new answer replaces the previous one

#### Scenario: Cancel
- **WHEN** the asker cancels while waiting
- **THEN** the request is aborted, the question stays in the box and a late answer is not shown

### Requirement: Creating the report
From an answer, Create report SHALL take a name (the plan's title by default) and a folder the asker can create reports in, create the report through the normal create path in the asker's browser time zone, and open it in Editing. The report SHALL hold no record of the question.

#### Scenario: Create and edit
- **WHEN** an editor creates a report from an answer showing revenue by category as a column chart
- **THEN** the report opens in Editing with that chart, and its fields, filters and calculations can be changed like any report's

#### Scenario: Time zone
- **WHEN** an editor in Europe/London creates a report from an answer
- **THEN** the report's time zone is Europe/London

#### Scenario: Create fails
- **WHEN** the name is taken, or the model changed so a field in the answer no longer exists
- **THEN** creating fails with the usual message and the answer stays on screen
