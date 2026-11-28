import { expect, test } from "bun:test";
import { z } from "zod";
import { available, CommandError, createCommandRegistry, unavailable } from "./commands";

test("describes, validates and invokes registered commands", async () => {
  const { register, facade } = createCommandRegistry();
  let signedIn = false;
  register(
    "reports.inspect",
    z.strictObject({ reportId: z.string() }),
    {
      summary: "Inspect a report",
      result: "Report metadata",
      effects: "Reads a report",
      prerequisites: "Signed-in session",
      examples: [{ reportId: "r1" }],
    },
    ({ reportId }) => {
      if (reportId === "missing") throw new CommandError("not_found", "Report missing");
      return { reportId };
    },
    () => (signedIn ? available : unavailable("unauthenticated", "Sign in first")),
  );
  expect(facade.version).toBe(1);
  expect(facade.help()).toMatchObject({ commands: [{ id: "reports.inspect", available: false }] });
  expect(facade.help("reports.inspect")).toMatchObject({
    input: { type: "object" },
    examples: [{ reportId: "r1" }],
  });
  expect(await facade.invoke("reports.inspect", { reportId: "r1" })).toMatchObject({
    ok: false,
    error: { code: "unauthenticated" },
  });
  signedIn = true;
  expect(await facade.invoke("reports.inspect", { reportId: 4 })).toMatchObject({
    ok: false,
    error: { code: "invalid_input" },
  });
  expect(await facade.invoke("reports.inspect", { reportId: "missing" })).toMatchObject({
    ok: false,
    error: { code: "not_found" },
  });
  expect(await facade.invoke("reports.inspect", { reportId: "r1" })).toEqual({
    ok: true,
    value: { reportId: "r1" },
  });
  expect(await facade.invoke("unknown")).toMatchObject({
    ok: false,
    error: { code: "unknown_command" },
  });
});
