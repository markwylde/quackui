import type { DuckDBConnection } from "@duckdb/node-api";
import { type Day, demandFactor } from "./calendar.ts";
import { Rng } from "./prng.ts";
import type { RetailContext } from "./retail.ts";
import type { ScaleParams } from "./scale.ts";
import type { Table } from "./schema.ts";
import { createTables, TableWriter } from "./writer.ts";

// Deliberately no foreign keys: relationships to retail must be inferred by column name.
const ts = (name: string, comment: string) => ({
  name,
  type: "TIMESTAMP",
  staging: "DOUBLE",
  convert: `make_timestamp(CAST(${name} * 1000000 AS BIGINT))`,
  comment,
});

export const WEB_TABLES: Table[] = [
  {
    name: "sessions",
    comment:
      "Website visits. customer_id matches retail dim_customer when the visitor was signed in.",
    primaryKey: ["session_id"],
    columns: [
      { name: "session_id", type: "INTEGER", comment: "Visit identifier." },
      {
        name: "customer_id",
        type: "INTEGER",
        comment:
          "Signed-in customer (null for anonymous visits); same keys as retail dim_customer.",
      },
      {
        name: "date_key",
        type: "INTEGER",
        comment: "Visit date in yyyymmdd form; same keys as retail dim_date.",
      },
      ts("started_at", "Visit start time (UTC)."),
      { name: "device", type: "VARCHAR", comment: "Device type: Desktop, Mobile or Tablet." },
      { name: "channel", type: "VARCHAR", comment: "Acquisition channel." },
      { name: "landing_page", type: "VARCHAR", comment: "First page of the visit." },
      { name: "pages_viewed", type: "INTEGER", comment: "Number of page events in the visit." },
      { name: "duration_seconds", type: "INTEGER", comment: "Visit length in seconds." },
      { name: "converted", type: "BOOLEAN", comment: "True when the visit reached checkout." },
    ],
  },
  {
    name: "page_events",
    comment: "Individual page events within website visits.",
    primaryKey: ["event_id"],
    columns: [
      { name: "event_id", type: "INTEGER", comment: "Event identifier." },
      { name: "session_id", type: "INTEGER", comment: "Visit the event belongs to." },
      ts("event_time", "Event time (UTC)."),
      {
        name: "event_type",
        type: "VARCHAR",
        comment: "page_view, product_view, add_to_cart or checkout.",
      },
      { name: "page_path", type: "VARCHAR", comment: "URL path of the page." },
      {
        name: "product_id",
        type: "INTEGER",
        comment: "Product viewed or added (null otherwise); same keys as retail dim_product.",
      },
    ],
  },
];

const DEVICES = ["Desktop", "Mobile", "Mobile", "Mobile", "Tablet"];
const CHANNELS = ["Organic search", "Paid search", "Email", "Social", "Direct", "Referral"];
const PAGES = ["/", "/deals", "/new", "/search", "/account", "/help"];

export async function generateWebAnalytics(
  con: DuckDBConnection,
  seed: string,
  p: ScaleParams,
  retail: RetailContext,
): Promise<void> {
  await createTables(con, WEB_TABLES);
  const rng = new Rng(seed, "web_analytics");
  const sessions = await TableWriter.open(con, WEB_TABLES[0] as Table);
  const events = await TableWriter.open(con, WEB_TABLES[1] as Table);
  const days = retail.days;
  const totalDemand = days.reduce((s, d) => s + demandFactor(d), 0);
  const perUnit = p.webSessions / totalDemand;
  let sessionId = 0;
  let eventId = 0;

  for (const day of days as Day[]) {
    const n = rng.poisson(perUnit * demandFactor(day));
    for (let i = 0; i < n; i++) {
      sessionId++;
      const customer = rng.chance(0.55) ? rng.int(1, retail.customerCount) : null;
      // Latest start leaves room for 30 events x 240 s, so every event stays on the same day.
      const start = day.epochSeconds + rng.int(0, 86399 - 31 * 240);
      const device = rng.pick(DEVICES);
      const channel = rng.pick(CHANNELS);
      const landing = rng.chance(0.4)
        ? `/products/${retail.productPopularity.sample(rng) + 1}`
        : rng.pick(PAGES);
      const pages = 1 + Math.min(30, rng.poisson(3));
      const converted = rng.chance(customer ? 0.09 : 0.03);
      let t = start;
      for (let e = 0; e < pages; e++) {
        eventId++;
        const last = e === pages - 1;
        let type = "page_view";
        let path = e === 0 ? landing : rng.pick(PAGES);
        let product: number | null = null;
        if (last && converted) {
          type = "checkout";
          path = "/checkout";
        } else if (e === 0 && landing.startsWith("/products/")) {
          type = "product_view";
          product = Number(landing.slice(10));
        } else if (rng.chance(0.45)) {
          product = retail.productPopularity.sample(rng) + 1;
          type = rng.chance(0.2) ? "add_to_cart" : "product_view";
          path = `/products/${product}`;
        }
        events.row(eventId, sessionId, t, type, path, product);
        if (!last) t += rng.int(5, 240);
      }
      sessions.row(
        sessionId,
        customer,
        day.key,
        start,
        device,
        channel,
        landing,
        pages,
        t - start,
        converted,
      );
    }
  }
  await sessions.publish();
  await events.publish();
}
