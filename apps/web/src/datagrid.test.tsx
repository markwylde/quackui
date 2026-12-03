import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { type Column, DataGrid } from "@/shell/ListPreview";

afterEach(cleanup);

type Row = { id: string; level: number; open?: boolean };
const rows: Row[] = [
  { id: "a", level: 1, open: true },
  { id: "b", level: 2 },
  { id: "c", level: 1 },
];
const columns: Column<Row>[] = [{ key: "id", label: "Name", width: "1fr", render: (r) => r.id }];

function Grid({ tree, onKey }: { tree?: boolean; onKey?: (key: string, row: Row) => boolean }) {
  const [selected, setSelected] = useState<string | null>("a");
  return (
    <DataGrid
      label="Things"
      columns={columns}
      rows={rows}
      rowKey={(r) => r.id}
      rowLabel={(r) => r.id}
      selected={selected}
      onSelect={setSelected}
      rowAttrs={tree ? (r) => ({ level: r.level, expanded: r.open }) : undefined}
      onRowKey={onKey ? (e, r) => onKey(e.key, r) : undefined}
    />
  );
}

test("a plain grid stays a table with no tree attributes and arrow-key selection", async () => {
  render(<Grid />);
  expect(screen.getByRole("table", { name: "Things" })).toBeTruthy();
  expect(screen.queryByRole("treegrid")).toBeNull();
  const a = screen.getByRole("row", { name: "a" });
  expect(a.hasAttribute("aria-level")).toBe(false);
  expect(a.hasAttribute("aria-expanded")).toBe(false);
  a.focus();
  await userEvent.keyboard("{ArrowDown}");
  expect(screen.getByRole("row", { name: "b" }).getAttribute("aria-selected")).toBe("true");
});

test("tree rows carry level and expanded state, and a row key handler runs first", async () => {
  const seen: string[] = [];
  render(
    <Grid
      tree
      onKey={(key, row) => {
        seen.push(`${key}:${row.id}`);
        return key === "ArrowDown";
      }}
    />,
  );
  expect(screen.getByRole("treegrid", { name: "Things" })).toBeTruthy();
  const a = screen.getByRole("row", { name: "a" });
  expect(a.getAttribute("aria-level")).toBe("1");
  expect(a.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("row", { name: "b" }).hasAttribute("aria-expanded")).toBe(false);
  a.focus();
  // Handled by the page: the default selection move is skipped.
  await userEvent.keyboard("{ArrowDown}");
  expect(a.getAttribute("aria-selected")).toBe("true");
  // Not handled: the default handling still runs.
  await userEvent.keyboard("{ArrowUp}");
  expect(seen).toEqual(["ArrowDown:a", "ArrowUp:a"]);
});
