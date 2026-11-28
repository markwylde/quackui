import { expect, test } from "bun:test";
import {
  cronProblem,
  RunSummarySchema,
  ScheduleRequestSchema,
  StartRunRequestSchema,
} from "../src/index.ts";

test("cron minute gaps: at most every 5 minutes, exactly", () => {
  expect(cronProblem("0 7 * * *")).toBeNull();
  expect(cronProblem("*/5 * * * *")).toBeNull();
  expect(cronProblem("0,30 9-17 * * 1-5")).toBeNull();
  expect(cronProblem("* * * * *")).toMatch(/every 5 minutes/);
  expect(cronProblem("*/4 * * * *")).toMatch(/4 minutes apart/);
  expect(cronProblem("0,5,10,15,20,25,30,35,40,45,50,55,56 * * * *")).toMatch(/1 minute apart/);
  expect(cronProblem("58,1 * * * *")).toMatch(/3 minutes apart/);
  expect(cronProblem("0 7 * *")).toMatch(/five-field/);
  expect(cronProblem("61 * * * *")).toMatch(/minute field/);
  expect(cronProblem("a * * * *")).toMatch(/minute field/);
});

test("run and schedule requests parse", () => {
  expect(StartRunRequestSchema.parse({ answers: { year: [2024], region: null } })).toEqual({
    answers: { year: [2024], region: null },
  });
  expect(
    ScheduleRequestSchema.parse({
      name: " Morning ",
      cron: "0 7 * * *",
      timezone: "Europe/London",
    }),
  ).toEqual({
    name: "Morning",
    cron: "0 7 * * *",
    timezone: "Europe/London",
    answers: {},
    enabled: true,
  });
  expect(ScheduleRequestSchema.safeParse({ name: "", cron: "x", timezone: "UTC" }).success).toBe(
    false,
  );
  expect(
    RunSummarySchema.safeParse({
      id: "r",
      report: { id: "x", name: "X" },
      trigger: "manual",
      requestedBy: null,
      schedule: null,
      scheduledFor: null,
      status: "queued",
      errorCode: null,
      error: null,
      cancelRequested: false,
      queuedAt: "2026-01-01T00:00:00Z",
      startedAt: null,
      finishedAt: null,
      durationMs: null,
    }).success,
  ).toBe(true);
});
