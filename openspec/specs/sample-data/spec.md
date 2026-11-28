# sample-data Specification

## Purpose
Ships realistic, reproducible example DuckDB databases with every install so users can explore QuackUI immediately and developers have stable fixtures for inference, querying and reporting.

## Requirements

### Requirement: Samples generated on first boot
On startup the system SHALL ensure the sample databases exist under `/data/samples`, generating any that are missing before the API reports sample data as ready. Generation SHALL NOT block the API from serving login and health requests.

#### Scenario: Fresh install
- **WHEN** the stack starts with an empty `/data`
- **THEN** `/data/samples/retail.duckdb` and `/data/samples/web_analytics.duckdb` are created

#### Scenario: API usable during generation
- **WHEN** generation is still running
- **THEN** `GET /api/health` returns 200 and reports sample data status as `generating`

### Requirement: Deterministic content
Generation SHALL be fully determined by a fixed seed, the generator version and the scale, independent of the current date: two installs with the same version and scale SHALL produce databases whose tables contain identical rows. Each generator version SHALL pin an explicit date range (version 1: 2023-01-01 to 2025-12-31).

#### Scenario: Two installs match
- **WHEN** samples are generated on two machines with the same generator version and scale
- **THEN** a checksum over every row of every table, in primary-key order, is identical on both

#### Scenario: Independent of clock
- **WHEN** samples are generated on different calendar dates
- **THEN** the date range and contents are the same

### Requirement: Idempotent and versioned
Sample files SHALL be left untouched when the manifest's generator version and scale match the current ones and every listed file exists with its recorded size. Otherwise the whole sample set SHALL be regenerated, so all published samples always come from the same generation. Files outside `/data/samples` SHALL never be modified.

#### Scenario: Restart
- **WHEN** the API restarts and the samples are current
- **THEN** no sample file is rewritten

#### Scenario: Generator upgraded
- **WHEN** the generator version or scale changes
- **THEN** all samples are regenerated and the old files are replaced only after every new file is complete

#### Scenario: File deleted
- **WHEN** a user deletes `retail.duckdb` but the manifest is current
- **THEN** the sample set is regenerated on the next startup

### Requirement: Safe publication
Generation SHALL hold an exclusive lock so only one generator (API instance or CLI) runs at a time, SHALL write new files under unique temporary names, and SHALL write the manifest last. A lock left by an interrupted or recreated API container SHALL NOT block the next start. Generation SHALL refuse a samples directory that is a symbolic link. An interrupted generation SHALL leave the previous complete set, or no manifest, and its temporary files SHALL be removed on the next run.

#### Scenario: Concurrent generators
- **WHEN** the API and the CLI start generation at the same time
- **THEN** one waits or exits and the published set comes from a single generation

#### Scenario: Interrupted generation
- **WHEN** generation is killed midway
- **THEN** the next startup removes leftover temporary files and produces a complete, consistent set

#### Scenario: Container recreated mid-generation
- **WHEN** the API container is killed during generation and recreated (new hostname, possibly the same pid)
- **THEN** the new container generates the samples without waiting on the old lock

### Requirement: Opt-out and scale
`QUACKUI_SAMPLES=false` SHALL disable sample generation and report sample status as `disabled`. `QUACKUI_SAMPLE_SCALE` (`small`, `medium`, `large`; default `medium`) SHALL control row volume: `small` 10k-100k sales lines, `medium` 0.8M-1.2M, `large` 8M-12M. `medium` SHALL generate in under 60 seconds with 4 CPU cores and 4 GB RAM available to the container.

#### Scenario: Samples disabled
- **WHEN** `QUACKUI_SAMPLES=false`
- **THEN** no sample files are generated

#### Scenario: Small scale
- **WHEN** `QUACKUI_SAMPLE_SCALE=small`
- **THEN** the retail sales table has between 10,000 and 100,000 rows

#### Scenario: Medium performance
- **WHEN** `medium` samples are generated in the API container with 4 CPU cores and 4 GB RAM
- **THEN** generation completes in under 60 seconds

### Requirement: Retail star schema
`retail.duckdb` SHALL contain a star schema with fact tables `sales` (order-line grain), `returns` (return-line grain) and `inventory_snapshots` (weekly stock per product and store, taken on Sundays), and dimensions `dim_date`, `dim_customer`, `dim_product`, `dim_store` and `dim_promotion`, linked by declared foreign keys.

#### Scenario: Foreign keys declared
- **WHEN** the database constraints are inspected
- **THEN** every fact-table key column referencing a dimension has a declared foreign key

#### Scenario: Weekly inventory grain
- **WHEN** distinct `date_key` values in `inventory_snapshots` are listed
- **THEN** every one is a Sunday and there is exactly one row per product, store and date

#### Scenario: Returns reference sales
- **WHEN** `returns` is joined to `sales` on its sales line reference
- **THEN** every return matches exactly one sales line with the same product, a return date on or after the sale date, and a returned quantity not exceeding the sold quantity

#### Scenario: Multiple facts share dimensions
- **WHEN** the schema is inspected
- **THEN** `sales`, `returns` and `inventory_snapshots` each reference `dim_date` and `dim_product`

### Requirement: Self-describing metadata
Every sample table and column SHALL carry a human-readable comment, and dimensions SHALL contain natural hierarchies (date year > quarter > month > day; product category > subcategory > product; store country > region > city > store).

#### Scenario: Comments present
- **WHEN** table and column metadata for any sample database is listed
- **THEN** every table and every column has a non-empty comment

### Requirement: Realistic distributions
Sample data SHALL exhibit realistic patterns: seasonality and weekday effects in sales, a long-tail product popularity, regional differences, promotions that lift volume, and return rates that vary by category.

#### Scenario: Seasonality visible
- **WHEN** monthly total sales are compared
- **THEN** December exceeds the yearly monthly average by at least 25%

#### Scenario: Long tail
- **WHEN** products are ranked by units sold
- **THEN** the top 20% of products account for at least 60% of units

#### Scenario: Promotion lift
- **WHEN** average daily units per product are compared on promoted and non-promoted days
- **THEN** promoted days are at least 15% higher

#### Scenario: Return rate varies
- **WHEN** return rate is computed per product category
- **THEN** the highest category rate is at least twice the lowest

### Requirement: Modelling edge cases included
Samples SHALL deliberately include cases that model inference and query generation must handle: numeric columns that are not measures (e.g. `year`, `postal_code`), a non-additive measure (`unit_price`), a semi-additive measure (`inventory_snapshots.on_hand_qty`), and a second database with no declared foreign keys.

#### Scenario: Undeclared relationships
- **WHEN** `web_analytics.duckdb` constraints are inspected
- **THEN** it has no foreign keys, yet its `customer_id` and `product_id` columns match keys in `retail.duckdb` by name and value

### Requirement: Cross-database sample
`web_analytics.duckdb` SHALL contain `sessions` and `page_events` tables over the same customers, products and date range as `retail.duckdb`, so cross-source models can be demonstrated.

#### Scenario: Shared keys
- **WHEN** `web_analytics` customer and product keys are compared with `retail.dim_customer` and `retail.dim_product`
- **THEN** every non-null customer and product key exists in the matching retail dimension, and all event dates fall within the retail date range
