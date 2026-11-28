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
