# @quackui/seed

Deterministic generators for QuackUI's sample DuckDB databases. The API runs them on first boot
(in a `Worker`) and writes the results to `/data/samples`; you can also run them by hand.

```sh
# from the repo root (Bun runs in Docker)
scripts/bun.sh packages/seed/src/cli.ts --dir /w/data/samples --scale small
```

| Variable / flag                    | Default                     | Meaning                                                        |
| ---------------------------------- | --------------------------- | -------------------------------------------------------------- |
| `QUACKUI_SAMPLES`                  | `true`                      | `false` disables generation entirely (API reports `disabled`). |
| `QUACKUI_SAMPLE_SCALE` / `--scale` | `medium`                    | `small`, `medium` or `large`.                                  |
| `--dir`                            | `$QUACKUI_DATA_DIR/samples` | Output directory.                                              |

## Determinism

Content depends only on the generator version (`GENERATOR_VERSION`), the seed and the scale, never
on the clock. Version 1 pins the date range **2023-01-01 to 2025-12-31**. Each table draws from its
own xoshiro128** stream, so rows are identical on every machine (tests compare an md5 over every
row of every table). File bytes may differ between runs; contents do not.

Bump `GENERATOR_VERSION` whenever output changes: every install then regenerates the whole set.

## Safety

- A lock file (`.lock`, pid + host + start time; stale after the process dies or 30 minutes) lets
  only one generator (API or CLI) run at a time.
- New files are written as `*.tmp-<run>`, published by rename, and `.manifest.json` is written
  last. A crash leaves either the previous complete set or no manifest, which forces a full
  regeneration. Leftover temporary files are removed on the next run.
- A set is current only when the manifest's version and scale match and every listed file exists
  with its recorded size; otherwise the whole set is regenerated.
- Nothing outside the output directory is touched.

## Scales

| Scale  | Customers | Products | Stores | Sales lines | Web sessions |
| ------ | --------: | -------: | -----: | ----------: | -----------: |
| small  |     2,000 |      120 |      6 |        ~40k |          ~8k |
| medium |    25,000 |      800 |     20 |       ~1.0M |        ~150k |
| large  |   120,000 |    2,500 |     50 |        ~10M |        ~1.5M |

Measured: `medium` generates in **~13 s** in the `oven/bun:1-debian` container limited to 4 CPUs
and 4 GB (`--cpus 4 --memory 4g`); the spec's target is under 60 s. `small` takes ~2 s.

## retail.duckdb

A star schema with three fact tables sharing conformed dimensions. Every table and column has a
`COMMENT`, and every fact key has a declared foreign key.

```
                 +-------------+     +--------------+
                 |  dim_date   |     | dim_customer |
                 +------+------+     +------+-------+
                        |                   |
 +-------------+   +----+-------------------+----+   +---------------+
 | dim_product |---|            sales            |---| dim_promotion |
 +------+------+   |  (order-line grain)         |   +---------------+
        |          +----+--------------+---------+
        |               |              |
        |          +----+-----+   +----+------+
        +----------| returns  |   | dim_store |
        |          +----------+   +----+------+
        |                              |
        |     +---------------------+  |
        +-----| inventory_snapshots |--+   (weekly, Sundays; also -> dim_date)
              +---------------------+
```

- **Hierarchies:** date year > quarter > month > day; product category > subcategory > product;
  store country > region > city > store.
- **Patterns:** December peak and weekend lift; Zipf (long-tail) product popularity; regional
  differences in store performance; promotions lift volume in their category; return rates vary
  by category (Grocery ~1.5% to Apparel ~20%).
- **Modelling edge cases (on purpose):**
  - numeric columns that are not measures: `dim_date.year`, `dim_store.opened_year`,
    `dim_customer.birth_year`, `dim_customer.postal_code`;
  - non-additive measures: `sales.unit_price`, `dim_product.list_price`;
  - semi-additive measures: `inventory_snapshots.on_hand_qty`, `on_order_qty` (sum across
    products/stores, not across dates);
  - two facts at different grains (`sales`, `returns`) that double-count if joined naively.

## web_analytics.duckdb

`sessions` and `page_events` over the same customers, products and dates as retail, but with **no
foreign keys**: `customer_id`, `product_id` and `date_key` match retail only by name and value,
so cross-source models must infer the joins.
