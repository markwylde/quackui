# Browser commands

Open QuackUI in a browser and evaluate JavaScript in the page context.

```js
window.quack.help();
await window.quack.invoke("example.unknown");
```

The first call returns the API version and command catalog. Pass a listed command ID to `help(id)` for its input schema, examples, result and effects. The second call demonstrates the structured error envelope with an unknown ID. A successful invocation returns `{ ok: true, value }`.

Availability reflects the signed-in session and current workspace. Use IDs from inspection and list commands when building command inputs.

## Report editing

From a signed-in tab, discover the report and its fields before adding a table. Open an existing report in Editing or invoke `reports.create` with a model ID.

```js
const workspace = await window.quack.invoke("workspace.inspect");
const docId = workspace.value.active;
const fields = await window.quack.invoke("reports.fields", { docId });
// Select the field IDs for the table in the order they should appear.
const fieldIds = fields.value.slice(0, 2).map(({ id }) => id);
const added = await window.quack.invoke("tables.add", { docId, fieldIds });
```

The editor shows the new block immediately. `reports.save` persists the draft, and `reports.undo` uses the same history as the ribbon. Run commands execute the saved revision.

## Calculations

Report calculations are fields defined by a formula. Check a formula, add it, then use its ID like any other field:

```js
const check = await window.quack.invoke("reports.checkFormula", {
  docId,
  role: "measure",
  formula: "[Net amount] / [Quantity]",
});
const calc = await window.quack.invoke("reports.setCalculation", {
  docId,
  calculation: { label: "Net per unit", role: "measure", formula: "[Net amount] / [Quantity]" },
});
await window.quack.invoke("tables.add", { docId, fieldIds: [calc.value.id] });
```

Formulas name fields in brackets by ID or label; they are stored with IDs. Each change is one undoable edit. `reports.deleteCalculation` refuses a calculation that blocks, filters or other calculations use, and lists those uses. Model calculations (`mc:` IDs) appear in `reports.fields`; admins change them in the model editor with `models.checkFormula`, `models.setCalculation` and `models.deleteCalculation`, then `models.save`.

## Conditional formatting

Give a table column or crosstab measure highlight rules and a colour scale. `help("formatting.setRules")` lists the conditions for each type of value, the tones, the icons and the scales.

```js
const at = { docId, blockId, fieldId };
await window.quack.invoke("formatting.setRules", {
  ...at,
  rules: [{ op: "lt", values: [0], tone: "negative", icon: "down", note: "Loss" }],
});
await window.quack.invoke("formatting.setScale", { ...at, scale: { scheme: "blue" } });
await window.quack.invoke("formatting.inspect", at);
```

Rules are checked in order and the first match wins. `formatting.reorderRules` takes every rule ID in the new order, and `formatting.clear` removes the field's rules and scale. Each call is one undoable edit. After saving and switching to Reading, `reports.inspectRendering` lists the cells that matched, with the rule ID and tone.

## Pending decisions

Closing a dirty tab or requesting a deletion can return `{ state: "pending", operationId }` as the success value. Call `operations.inspect` with that ID to read the visible decision and its allowed choices. The user can answer in the browser, or the caller can invoke `decisions.answer` with the displayed `decisionId` and a `choice` ID. Inspect the operation again to read its final outcome. Recent completed operations are kept for inspection while the workspace remains open.

For `sources.upload`, pass a browser `File` as the `file` input. `window.quack` uses the signed-in tab's access and existing validation.

## Grouped edits and rendered rows

Once `reports.create`, `workspace.open`, or `workspace.setMode` completes a report transition, the requested editor or reader is ready for its next command. If a transition returns a pending operation, wait for that operation to succeed. The editor-ready signal covers the draft and model fields. Queries load independently.

Use `help("reports.applyEdits")` for the edit shapes and `help("blocks.setGeometry")` for grid and free-form dimensions. Detailed authoring help includes `resultSchema` for the success value and `relatedCommands` for finding IDs. A group validates the final draft and adds one undo step.

```js
const { value } = await window.quack.invoke("reports.applyEdits", {
  docId,
  edits: [
    { type: "setMetadata", name: "Sales scorecard" },
    {
      type: "addBlock",
      block: {
        type: "table",
        title: "Sales by region",
        columns: fieldIds,
        layout: { x: 0, y: 0, w: 560, h: 360 },
      },
    },
  ],
});
const [blockId] = value.addedBlockIds;
```

After saving and switching to Reading, call `reports.inspectRendering` with `{ docId, blockId }`. The command reports horizontal and vertical overflow, and how many rows fit vertically on the current table page. A `not_rendered` result means the table is unavailable or its preview has yet to render.

## Folders and permissions

Every report lives in one folder. `folders.list` returns the folders you can see with your `permission`, `canCreate` and `canManage` on each; your My reports is the private folder with no parent. A folder you can see under a parent you can't see has `parentId: null`.

`reports.create` and `reports.duplicate` take an optional `folderId`. A report created without one goes to your My reports, which only you and admins can see. A duplicate without one goes to the original's folder if you can edit it, and otherwise to My reports. `reports.move` publishes a report to another folder you can edit; its schedules and runs follow it.

```js
const folders = (await window.quack.invoke("folders.list")).value;
const shared = folders.find((f) => f.kind === "shared" && f.permission === "edit");
await window.quack.invoke("reports.move", { reportId, folderId: shared.id });
```

Admins manage groups (`groups.*`), folder grants (`folders.grants`, `folders.setGrants`) and model use (`models.grants`, `models.setGrants`), and row security (`models.rowSecurity`, `models.setRowSecurity`, `models.setRowRule`, `models.deleteRowRule`, `models.previewRowAccess`), user attributes that rules refer to (`attributes.*`, `users.attributes`, `users.setAttribute`), and column security per source (`sources.columnSecurity`, `sources.setColumnSecurity`, `sources.previewColumnAccess`). A `row_security_overlap` refusal lists the models that read the same tables; send that list back as `acknowledgeOverlap` to go ahead. Anything you can't see answers `not_found`, the same as an unknown id.
