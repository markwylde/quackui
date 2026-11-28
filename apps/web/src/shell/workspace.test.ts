import { describe, expect, test } from "bun:test";
import { createWorkspace, lastSessionKey, MAX_TABS, readSaved, storageKey } from "./workspace";

function memory() {
  const m = new Map<string, string>();
  return {
    map: m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

const report = (ref: string) => ({ kind: "report" as const, ref });

describe("workspace store", () => {
  test("opening adds a tab next to the active one and activates it", () => {
    const ws = createWorkspace("u1", memory());
    const a = ws.open(report("a"));
    const b = ws.open(report("b"));
    ws.activate(a);
    const c = ws.open(report("c"));
    expect(ws.get().docs.map((d) => d.id)).toEqual([a, c, b]);
    expect(ws.get().active).toBe(c);
  });

  test("opening an open document switches to it and can change its mode", () => {
    const ws = createWorkspace("u1", memory());
    const a = ws.open(report("a"));
    ws.open(report("b"));
    ws.open(report("a"), { mode: "edit" });
    expect(ws.get().docs).toHaveLength(2);
    expect(ws.get().active).toBe(a);
    expect(ws.find(a)?.mode).toBe("edit");
  });

  test("closing the active tab activates its neighbour", () => {
    const ws = createWorkspace("u1", memory());
    const a = ws.open(report("a"));
    const b = ws.open(report("b"));
    const c = ws.open(report("c"));
    ws.activate(b);
    expect(ws.close(b)).toBe(c);
    expect(ws.close(c)).toBe(a);
    expect(ws.close(a)).toBeNull();
    expect(ws.get().docs).toEqual([]);
  });

  test("reorder keeps every document", () => {
    const ws = createWorkspace("u1", memory());
    const a = ws.open(report("a"));
    const b = ws.open(report("b"));
    ws.reorder([b, a]);
    expect(ws.get().docs.map((d) => d.id)).toEqual([b, a]);
    ws.reorder([a]);
    expect(ws.get().docs.map((d) => d.id)).toEqual([a, b]);
  });

  test("remembers open documents and panes per user, not dirty flags", () => {
    const store = memory();
    const ws = createWorkspace("u1", store);
    const a = ws.open(report("a"), { mode: "edit" });
    ws.setTitle(a, "Sales overview");
    ws.setDirty(a, true);
    ws.setPane("left", { size: 300 });
    const again = createWorkspace("u1", store);
    expect(again.get().docs).toEqual([
      { kind: "report", ref: "a", id: a, mode: "edit", title: "Sales overview" },
    ]);
    expect(again.get().active).toBe(a);
    expect(again.get().dirty).toEqual({});
    expect(again.get().panes.left.size).toBe(300);
    expect(createWorkspace("u2", store).get().docs).toEqual([]);
  });

  test("ignores corrupt, foreign and unknown-version storage", () => {
    expect(readSaved("{not json")).toBeNull();
    expect(readSaved(JSON.stringify({ v: 2, docs: [] }))).toBeNull();
    const saved = readSaved(
      JSON.stringify({
        v: 1,
        docs: [report("a") && { kind: "report", ref: "a", mode: "read" }, { kind: "nope" }],
        active: "nope:1",
        panes: { left: { size: "big" } },
      }),
    );
    expect(saved?.docs.map((d) => d.id)).toEqual(["report:a"]);
    expect(saved?.active).toBeNull();
    expect(saved?.panes.left.size).toBe(248);
    const store = memory();
    store.setItem(storageKey("u1"), "garbage");
    expect(createWorkspace("u1", store).get().docs).toEqual([]);
  });

  test("recent documents are kept newest first once titled", () => {
    const ws = createWorkspace("u1", memory());
    const a = ws.open(report("a"));
    expect(ws.get().recent).toEqual([]);
    ws.setTitle(a, "A");
    const b = ws.open(report("b"), { title: "B" });
    ws.activate(a);
    expect(ws.get().recent.map((r) => r.title)).toEqual(["A", "B"]);
    ws.close(b);
    expect(ws.get().recent).toHaveLength(2);
  });

  test("past the tab limit the least recently used clean tab closes", () => {
    const ws = createWorkspace("u1", memory());
    const first = ws.open(report("0"));
    ws.setDirty(first, true);
    for (let i = 1; i < MAX_TABS; i++) ws.open(report(String(i)));
    ws.open(report("extra"));
    const ids = ws.get().docs.map((d) => d.id);
    expect(ids).toHaveLength(MAX_TABS);
    expect(ids).toContain(first);
    expect(ids).not.toContain("report:1");
  });

  test("sign-out keeps a last session that can be reopened once", () => {
    const store = memory();
    const ws = createWorkspace("u1", store);
    ws.open(report("a"));
    const b = ws.open(report("b"));
    ws.open({ kind: "modelDraft", ref: "d1" }, { data: { name: "x" } });
    ws.activate(b);
    ws.endSession();
    expect(ws.get().docs).toEqual([]);
    expect(store.getItem(lastSessionKey("u1"))).toBeTruthy();
    expect(ws.lastSession()?.docs.map((d) => d.ref)).toEqual(["a", "b"]);
    expect(ws.restoreLast()).toBe(b);
    expect(ws.get().docs.map((d) => d.ref)).toEqual(["a", "b"]);
    expect(ws.lastSession()).toBeNull();
  });

  test("notifies subscribers and skips no-op changes", () => {
    const ws = createWorkspace("u1", memory());
    let n = 0;
    ws.subscribe(() => n++);
    const a = ws.open(report("a"));
    ws.open(report("a"));
    ws.setMode(a, "read");
    ws.setDirty(a, false);
    expect(n).toBe(1);
  });
});

test("individual tools remember a shared destination", () => {
  const storage = memory();
  const ws = createWorkspace("dock", storage);
  ws.moveTab("report:right:properties", "left");
  expect(createWorkspace("dock", storage).get().tabPositions).toEqual({
    "report:right:properties": "left",
  });
});
