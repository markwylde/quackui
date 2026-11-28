import { afterEach, expect, test } from "bun:test";
import { setColumn } from "@quackui/report";
import { type Block, ReportDefinitionSchema, type TableColumn } from "@quackui/shared";
import { act, cleanup, renderHook } from "@testing-library/react";
import { HISTORY_LIMIT, useHistory } from "./components/report/canvas/history";

afterEach(() => cleanup());

const def = ReportDefinitionSchema.parse({
  blocks: [{ id: "a", type: "table", layout: { x: 0, y: 0, w: 480, h: 240 } }],
});
const start = { def, name: "R", description: "" };

test("edits undo and redo; no-ops and refusals add no step", () => {
  const { result } = renderHook(() => useHistory(start));
  act(() =>
    result.current.dispatch({ type: "layout", id: "a", rect: { x: 0, y: 0, w: 480, h: 240 } }),
  );
  act(() => result.current.dispatch({ type: "remove", id: "nope" }));
  expect(result.current.canUndo).toBe(false);

  act(() =>
    result.current.dispatch({ type: "layout", id: "a", rect: { x: 8, y: 0, w: 480, h: 240 } }),
  );
  act(() => result.current.dispatch({ type: "remove", id: "a" }));
  expect(result.current.doc.def.blocks).toHaveLength(0);
  act(() => result.current.undo());
  expect(result.current.doc.def.blocks[0]?.layout.x).toBe(8);
  act(() => result.current.undo());
  expect(result.current.doc.def.blocks[0]?.layout.x).toBe(0);
  act(() => result.current.redo());
  expect(result.current.doc.def.blocks[0]?.layout.x).toBe(8);
  // A new edit drops the redo steps.
  act(() => result.current.setMeta("description", "d"));
  expect(result.current.canRedo).toBe(false);
});

test("typing in one field is one step; history is capped and resets", () => {
  const { result } = renderHook(() => useHistory(start));
  act(() => result.current.setMeta("name", "Re"));
  act(() => result.current.setMeta("name", "Rep"));
  act(() => result.current.setMeta("name", "Rep"));
  act(() => result.current.undo());
  expect(result.current.doc.name).toBe("R");
  expect(result.current.canUndo).toBe(false);

  for (let i = 1; i <= HISTORY_LIMIT + 5; i++)
    act(() =>
      result.current.dispatch({
        type: "layout",
        id: "a",
        rect: { x: 0, y: i * 8, w: 480, h: 240 },
      }),
    );
  let steps = 0;
  while (result.current.canUndo) {
    act(() => result.current.undo());
    steps++;
  }
  expect(steps).toBe(HISTORY_LIMIT);
  act(() => result.current.reset(start));
  expect([result.current.canUndo, result.current.canRedo]).toEqual([false, false]);
});

test("a structurally identical edit after undo keeps both stacks", () => {
  const { result } = renderHook(() => useHistory(start));
  act(() =>
    result.current.dispatch({ type: "layout", id: "a", rect: { x: 8, y: 0, w: 480, h: 240 } }),
  );
  act(() => result.current.undo());
  const same = ReportDefinitionSchema.parse(JSON.parse(JSON.stringify(def))).blocks[0];
  if (same) act(() => result.current.dispatch({ type: "block", id: "a", block: same }));
  expect([result.current.canUndo, result.current.canRedo]).toEqual([false, true]);
});

test("a column setting is one undo step; setting it to what it is adds none", () => {
  const { result } = renderHook(() => useHistory(start));
  const table = () => result.current.doc.def.blocks[0] as Block;
  act(() =>
    result.current.dispatch({
      type: "block",
      id: "a",
      block: { ...(table() as Block & { type: "table" }), columns: [{ field: "d:x" }] },
    }),
  );
  act(() =>
    result.current.dispatch({
      type: "block",
      id: "a",
      block: setColumn(table(), "d:x", { width: 140 }),
    }),
  );
  // The same width again changes nothing.
  act(() =>
    result.current.dispatch({
      type: "block",
      id: "a",
      block: setColumn(table(), "d:x", { width: 140 }),
    }),
  );
  const col = () =>
    table().type === "table" ? (table() as { columns: TableColumn[] }).columns[0] : null;
  expect(col()).toEqual({ field: "d:x", width: 140 });
  act(() => result.current.undo());
  expect(col()).toEqual({ field: "d:x" });
  act(() => result.current.undo());
  expect(result.current.canUndo).toBe(false);
});
