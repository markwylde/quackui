import { describe, expect, test } from "bun:test";
import {
  AUDIT_ACTIONS,
  AUDIT_KINDS,
  AuditEntrySchema,
  AuditListQuerySchema,
  auditKindOf,
  PutAuditSettingsRequestSchema,
  shortensRetention,
} from "../src/index.ts";

describe("audit schemas", () => {
  test("every action is in exactly one kind", () => {
    const all = AUDIT_KINDS.flatMap((k) => [...AUDIT_ACTIONS[k]]);
    expect(new Set(all).size).toBe(all.length);
    for (const k of AUDIT_KINDS) for (const a of AUDIT_ACTIONS[k]) expect(auditKindOf(a)).toBe(k);
    expect(auditKindOf("future.action")).toBeNull();
  });

  test("filters: known kinds and results, ids and instants; unknown actions are allowed", () => {
    const ok = (q: object) => AuditListQuerySchema.safeParse(q).success;
    expect(ok({})).toBe(true);
    expect(ok({ kind: "access", outcome: "failure", action: "future.action" })).toBe(true);
    expect(ok({ from: "2026-03-29T00:00:00+01:00", to: "2026-03-30T00:00:00Z" })).toBe(true);
    for (const bad of [
      { kind: "other" },
      { outcome: "maybe" },
      { actorId: "x" },
      { from: "yesterday" },
      { limit: "0" },
      { limit: "201" },
      { q: "x".repeat(201) },
    ])
      expect(ok(bad)).toBe(false);
    expect(AuditListQuerySchema.parse({ limit: "20" }).limit).toBe(20);
  });

  test("retention is 30 to 3650 whole days or forever", () => {
    const ok = (retentionDays: unknown) =>
      PutAuditSettingsRequestSchema.safeParse({ retentionDays, expected: 365 }).success;
    for (const d of [30, 365, 3650, null]) expect(ok(d)).toBe(true);
    for (const d of [29, 3651, 30.5, "90", undefined]) expect(ok(d)).toBe(false);
    expect(shortensRetention(365, 90)).toBe(true);
    expect(shortensRetention(null, 3650)).toBe(true);
    expect(shortensRetention(90, 365)).toBe(false);
    expect(shortensRetention(90, null)).toBe(false);
    expect(shortensRetention(90, 90)).toBe(false);
  });

  test("an entry of an unknown action still reads", () => {
    const entry = {
      id: "1",
      at: new Date().toISOString(),
      actor: { kind: "system", id: null, name: "Scheduler", email: null },
      action: "future.action",
      outcome: "success",
      target: { type: null, id: null, name: null },
      ip: null,
      details: {},
    };
    expect(AuditEntrySchema.parse(entry).action).toBe("future.action");
  });
});
