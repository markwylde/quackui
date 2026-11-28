# @quackui/catalog

Everything QuackUI knows about DuckDB files and how it turns them into models.

| Module           | What it does                                                                                                                                                                                                                                                                        | Runs in            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `discover.ts`    | Recursively finds DuckDB files (extension + `DUCK` header), skipping hidden, temporary and escaping-symlink entries.                                                                                                                                                                | API                |
| `introspect.ts`  | Opens a file `READ_ONLY` in a private in-memory DuckDB (no extension autoload, no external access) and reads tables, columns, keys, comments, row counts, sampled stats, uniqueness and hierarchy dependency checks. `probe()` is the cheap "does it open?" check used for uploads. | API worker         |
| `fingerprint.ts` | sha256 of the structure only (no comments, counts or stats). A changed fingerprint flags models as needing review.                                                                                                                                                                  | API                |
| `infer.ts`       | Drafts a model from catalogs + stats. Pure and deterministic.                                                                                                                                                                                                                       | API (browser-safe) |
| `validate.ts`    | Checks a model against catalogs. Pure; imported by the web app as `@quackui/catalog/validate`.                                                                                                                                                                                      | API and browser    |

## Inference rules

Every drafted item carries `inference: { confidence: "sure" | "unsure", reason, reviewed }`.
Unsure items must be reviewed before a model can be saved.

1. **Relationships.** Declared foreign keys are sure. A `*_id`/`*_key` column that matches a key
   (primary, unique, or verified unique in the data) of the same name in another table is an
   unsure relationship; a target in the same source wins, otherwise the first alias.
2. **Table roles.** Tables with outgoing relationships and numeric non-key columns (or that nothing
   references) are facts; referenced tables without outgoing relationships are dimensions.
3. **Joins.** A relationship becomes a join only when its target is a dimension. Fact-to-fact links
   (`returns.sales_line_id`, `page_events.session_id`) become dimensions on the referencing fact,
   because joining them would double-count. A join that would create a cycle or a second path to
   the same table is not added.
4. **Columns.** Dimension tables: every column is a dimension. Fact tables: numbers named like years,
   codes or ids are dimensions; prices, rates and percentages are `avg` measures (non-additive,
   unsure); other numbers are `sum` measures. Every fact gets a row count.
5. **Snapshots.** Facts named like `snapshot`/`inventory`/`balance` (or with `on_hand`-style columns)
   get semi-additive measures over a date dimension, preferring a joined calendar table.
6. **Hierarchies.** Calendar tables (year, quarter, month, date) get a qualified calendar hierarchy.
   Name chains (`category > subcategory > product`, `country > region > city > store`) are proposed
   when introspection verified each level maps to one parent; the longest valid prefix is kept.

## Adding a rule

1. If the rule needs data facts, compute them in `introspect.ts` and store them in `CatalogStats`
   (add the field to `packages/shared/src/sources.ts`), so inference stays a pure function.
2. Implement the rule in `infer.ts`, giving every item a deterministic id and a reason a person can
   act on. Mark it `unsure` unless the evidence is declared metadata.
3. If the rule introduces a new kind of mistake a person could make, add a check to `validate.ts`.
4. Add tests in `test/infer.test.ts` against the small samples (`test/fixtures.ts`).

```sh
scripts/bun.sh test --cwd packages/catalog
```
