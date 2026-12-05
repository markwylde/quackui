import { expect, test } from "bun:test";
import "@/App";
import coverage from "../../browser-command-coverage.json";
import { browserCommands } from "./commands";

test("every mapped interface operation resolves to the published command contract", async () => {
  const { help, invoke } = browserCommands.facade;
  const mapped = new Set(Object.values(coverage).flat());
  expect(help().commands.map(({ id }) => id)).toEqual(
    [...mapped].sort((a, b) => a.localeCompare(b)),
  );
  for (const id of mapped) {
    expect(help(id)).toMatchObject({
      id,
      available: false,
      summary: expect.any(String),
      input: expect.any(Object),
      effects: expect.any(String),
      result: expect.any(String),
      prerequisites: expect.any(String),
      examples: expect.any(Array),
    });
    expect(await invoke(id)).toMatchObject({
      ok: false,
      error: { code: "context_unavailable" },
    });
  }
});

test("report editing help names the editing context before a report is open", async () => {
  const { help, invoke } = browserCommands.facade;
  const tables = help("tables.add");
  expect(tables?.prerequisites).toContain("A report open in Editing");
  expect(tables?.notes?.join(" ")).toContain("reports.create");
  expect(tables?.result).toBe("Committed block ID");
  expect(tables).toMatchObject({
    available: false,
    reason: { code: "context_unavailable", message: expect.stringContaining('mode "edit"') },
  });
  expect(await invoke("tables.add", { docId: "d1" })).toMatchObject({
    ok: false,
    error: { code: "context_unavailable", message: expect.stringContaining("Editing") },
  });
});
