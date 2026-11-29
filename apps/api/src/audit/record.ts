/**
 * Writing audit entries (add-audit-log D1, D2, D4). Call `recordAudit` in the transaction of the
 * change it describes, so the two commit together. Details are built field by field by the caller,
 * never copied from a request: no secrets, definitions, results or answers.
 */
import type { AuditAction, AuditOutcome, RowRuleCondition } from "@quackui/shared";
import type { SQL } from "bun";
import { log } from "../log.ts";

export type AuditActor =
  | { kind: "user"; id: string; name: string | null; email: string | null }
  | { kind: "system"; name: "Single sign-on" | "Startup" | "Scheduler" }
  | { kind: "anonymous" };

export type AuditInput = {
  action: AuditAction;
  outcome?: AuditOutcome;
  target?: { type: string; id?: string | null; name?: string | null };
  details?: Record<string, unknown>;
};

/** Writes one entry as the request's user, in the caller's transaction. */
export type AuditFn = (tx: SQL, entry: AuditInput) => Promise<void>;

/** Limits on text length and list items; tighter ones apply in turn until details fit. */
const LIMITS = [
  { text: 500, items: 50 },
  { text: 200, items: 50 },
  { text: 100, items: 20 },
  { text: 60, items: 8 },
] as const;
const MAX_TEXT = LIMITS[0].text;
const MAX_ITEMS = LIMITS[0].items;
const MAX_DETAILS_BYTES = 32 * 1024;
const MAX_DEPTH = 8;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

// Postgres text and jsonb can't hold NUL, and jsonb can't hold a lone surrogate.
const clean = (s: string, max: number = MAX_TEXT) =>
  clip(s.replaceAll("\0", ""), max).replace(/\p{Surrogate}/gu, "\ufffd");

function bound(v: unknown, depth: number, max: { text: number; items: number }): unknown {
  if (typeof v === "string") return clean(v, max.text);
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : String(v);
  if (typeof v === "bigint") return String(v);
  if (depth >= MAX_DEPTH) return "…";
  if (Array.isArray(v)) {
    const items = v.slice(0, max.items).map((x) => bound(x, depth + 1, max));
    if (v.length > max.items) items.push(`… and ${v.length - max.items} more`);
    return items;
  }
  if (typeof v === "object")
    return Object.fromEntries(
      Object.entries(v)
        .filter(([, x]) => x !== undefined)
        .map(([k, x]) => [clean(k), bound(x, depth + 1, max)]),
    );
  return null;
}

/** Details within the entry's limits, whatever the caller passed; `truncated` if cut to fit. */
export function boundedDetails(details: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [i, max] of LIMITS.entries()) {
    const out = bound(details, 0, max) as Record<string, unknown>;
    if (i > 0) out.truncated = true;
    if (Buffer.byteLength(JSON.stringify(out)) <= MAX_DETAILS_BYTES) return out;
  }
  return { truncated: true };
}

const text = (s: string | null | undefined) => (s === null || s === undefined ? null : clean(s));

export async function recordAudit(
  tx: SQL,
  actor: AuditActor,
  entry: AuditInput,
  ip: string | null = null,
): Promise<void> {
  const user = actor.kind === "user" ? actor : null;
  const name = actor.kind === "anonymous" ? null : actor.name;
  await tx`
    INSERT INTO audit_log (actor_kind, actor_id, actor_name, actor_email, action, outcome,
      target_type, target_id, target_name, ip, details)
    VALUES (${actor.kind}, ${user?.id ?? null}, ${text(name)}, ${text(user?.email)}, ${entry.action},
      ${entry.outcome ?? "success"}, ${entry.target?.type ?? null}, ${text(entry.target?.id)},
      ${text(entry.target?.name)}, ${text(ip?.replace(/^::ffff:(?=\d+\.)/i, ""))},
      ${JSON.stringify(boundedDetails(entry.details))}::text::jsonb)`;
}

/** Records something that stands whether or not its entry can be stored; a failure is logged. */
export async function recordAuditQuietly(record: () => Promise<void>): Promise<void> {
  try {
    await record();
  } catch (err) {
    log.error("couldn't write an audit entry", { err: String(err) });
  }
}

/** Like `recordAuditQuietly`, inside a transaction that must go on if the entry fails. */
export async function recordAuditContained(tx: SQL, record: () => Promise<void>): Promise<void> {
  await tx.unsafe("SAVEPOINT audit_entry");
  try {
    await record();
    await tx.unsafe("RELEASE SAVEPOINT audit_entry");
  } catch (err) {
    await tx.unsafe("ROLLBACK TO SAVEPOINT audit_entry");
    log.error("couldn't write an audit entry", { err: String(err) });
  }
}

/** `{field: {from, to}}` of the fields that differ; null when none do. */
export function changesOf<T extends Record<string, unknown>>(
  from: T,
  to: { [K in keyof T]: unknown },
): Record<string, { from: unknown; to: unknown }> | null {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of Object.keys(from))
    if (!Bun.deepEquals(from[k], to[k])) out[k] = { from: from[k] ?? null, to: to[k] ?? null };
  return Object.keys(out).length ? out : null;
}

/**
 * A list's `{from, to}`. One too long to keep whole holds only what left and what came, so a
 * difference past the cut still shows.
 */
export function listChange(from: string[], to: string[]) {
  if (from.length <= MAX_ITEMS && to.length <= MAX_ITEMS) return { from, to };
  const [was, is] = [new Set(from), new Set(to)];
  return {
    from: from.filter((x) => !is.has(x)),
    to: to.filter((x) => !was.has(x)),
    unchanged: from.filter((x) => is.has(x)).length,
  };
}

/** Null when the lists hold the same items in the same order. */
export const listChanges = (field: string, from: string[], to: string[]) =>
  Bun.deepEquals(from, to) ? null : { [field]: listChange(from, to) };

const MAX_RULE_VALUES = 20;

/** The first of a list of values, and how many there are. */
export const valueDetails = (values: unknown[]) => ({
  values: values.slice(0, MAX_RULE_VALUES),
  valueCount: values.length,
});

/** Row rule conditions: the first values of each and how many there are, or its attribute. */
export const conditionDetails = (
  conditions: RowRuleCondition[],
  attributeNames: ReadonlyMap<string, string>,
) =>
  conditions.map((c) => ({
    dimension: c.dimension,
    ...("attribute" in c
      ? { attribute: attributeNames.get(c.attribute) ?? null, attributeId: c.attribute }
      : valueDetails(c.values)),
  }));

/** The details of a row rule: unrestricted, or its conditions. */
export const ruleDetails = (
  rule: { unrestricted: boolean; conditions: RowRuleCondition[] } | null,
  attributeNames: ReadonlyMap<string, string>,
) =>
  rule === null
    ? null
    : rule.unrestricted
      ? { unrestricted: true }
      : { conditions: conditionDetails(rule.conditions, attributeNames) };
