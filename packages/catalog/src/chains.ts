import type { CatalogColumn } from "@quackui/shared";
import { kindOfType } from "./types.ts";

/** Known hierarchy chains, coarse to fine. Each level lists name tokens to look for. */
export const CHAINS = [
  {
    name: "product",
    label: "categories",
    levels: [["category"], ["subcategory", "sub_category"], ["product", "item"]],
  },
  {
    name: "geography",
    label: "geography",
    levels: [["country"], ["region", "state"], ["city"], ["store", "location"]],
  },
] as const;

const KEYISH = /(_id|_key|_code)$/;

/** Find the column standing for a level token: exact, then `<token>_name`, `<token>_*`, `*_<token>`. */
export function matchLevel(
  tokens: readonly string[],
  columns: CatalogColumn[],
  used: Set<string>,
): string | null {
  const free = columns.filter((c) => c.supported && !used.has(c.name) && !KEYISH.test(c.name));
  for (const token of tokens) {
    const exact = free.find((c) => c.name === token);
    if (exact) return exact.name;
  }
  const text = free.filter((c) => kindOfType(c.type) === "text");
  for (const token of tokens) {
    const named = text.find((c) => c.name === `${token}_name`);
    if (named) return named.name;
  }
  for (const token of tokens) {
    const pre = text.find((c) => c.name.startsWith(`${token}_`));
    if (pre) return pre.name;
    const suf = text.find((c) => c.name.endsWith(`_${token}`));
    if (suf) return suf.name;
  }
  return null;
}

/** Leading run of matched levels (stops at the first level with no column). */
export function matchChain(
  levels: readonly (readonly string[])[],
  columns: CatalogColumn[],
): string[] {
  const used = new Set<string>();
  const out: string[] = [];
  for (const tokens of levels) {
    const col = matchLevel(tokens, columns, used);
    if (!col) break;
    used.add(col);
    out.push(col);
  }
  return out;
}

/** Calendar levels: year > quarter? > month > first DATE column. Null when not a calendar table. */
export function matchCalendar(columns: CatalogColumn[]): string[] | null {
  const has = (n: string) => columns.some((c) => c.name === n && kindOfType(c.type) === "number");
  const dates = columns.filter((c) => c.supported && /^DATE$/i.test(c.type.trim()));
  const date = dates.find((c) => c.name === "date") ?? dates[0];
  if (!has("year") || !has("month") || !date) return null;
  return ["year", ...(has("quarter") ? ["quarter"] : []), "month", date.name];
}

type Chain = { name: string; label: string; levels: string[]; scoped: boolean };

/** Match roles within their own prefix before gathering or looking up dependencies. */
export function hierarchyChains(columns: CatalogColumn[]): Chain[] {
  const unscoped = columns.filter((c) => !/^(product|customer|store)_/.test(c.name));
  const chains: Chain[] = CHAINS.map(({ name, label, levels }) => {
    // On a classic dimension the entity name belongs to the unprefixed hierarchy.
    // A scoped country or category instead reserves that name for its own hierarchy.
    const entity = name === "product" ? "product" : "store";
    const firstLevel = name === "product" ? "category" : "country";
    const legacyName = columns.some((c) => c.name === `${entity}_${firstLevel}`)
      ? []
      : columns.filter((c) => c.name === `${entity}_name`);
    return {
      name,
      label,
      levels: matchChain(levels, [...unscoped, ...legacyName]),
      scoped: false,
    };
  });
  for (const scope of ["product", "customer", "store"]) {
    const prefix = `${scope}_`;
    const scoped = columns
      .filter((c) => c.name.startsWith(prefix))
      .map((c) => ({ ...c, name: c.name.slice(prefix.length) }));
    const levels =
      scope === "product"
        ? [["category"], ["subcategory", "sub_category"], ["name", "product", "item"]]
        : [["country"], ["region", "state"], ["city"], ["name", scope, "location"]];
    chains.push({
      name: scope === "product" ? "product-scoped" : `${scope}-geography`,
      label: scope === "product" ? "product categories" : `${scope} geography`,
      levels: matchChain(levels, scoped).map((name) => prefix + name),
      scoped: true,
    });
  }
  return chains.filter((chain) => chain.levels.length >= 2);
}

export function calendarChains(columns: CatalogColumn[]): Chain[] {
  const calendar = matchCalendar(columns);
  const chains = calendar
    ? [{ name: "calendar", label: "calendar", levels: calendar, scoped: false }]
    : [];
  for (const col of columns) {
    if (!col.name.endsWith("_year")) continue;
    const prefix = col.name.slice(0, -"year".length);
    const scoped = columns
      .filter((c) => c.name.startsWith(prefix))
      .map((c) => ({ ...c, name: c.name.slice(prefix.length) }));
    const levels = matchCalendar(scoped);
    if (levels)
      chains.push({
        name: `${prefix}calendar`,
        label: `${prefix.slice(0, -1).replaceAll("_", " ")} calendar`,
        levels: levels.map((name) => prefix + name),
        scoped: true,
      });
  }
  return chains;
}
