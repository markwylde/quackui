import { expect, test } from "bun:test";
import { createDecisions } from "./decisions";

const request = {
  target: "report:a",
  title: "Close report?",
  choices: [
    { id: "cancel", label: "Cancel" },
    { id: "discard", label: "Don't save" },
  ],
};

test("queues decisions and only accepts each displayed ID once", async () => {
  const decisions = createDecisions();
  const first = (await decisions.run((ask) => ask(request))) as { operationId: string };
  const second = (await decisions.run((ask) => ask({ ...request, target: "report:b" }))) as {
    operationId: string;
  };
  const a = decisions.inspect(first.operationId).decision;
  const b = decisions.inspect(second.operationId).decision;
  if (!a || !b) throw new Error("Expected both decisions");
  expect(decisions.current()).toEqual(a);
  expect(decisions.inspect(second.operationId).canAnswer).toBe(false);
  await expect(decisions.respond(b.id, "discard")).rejects.toThrow();
  await decisions.respond(a.id, "cancel");
  await expect(decisions.respond(a.id, "discard")).rejects.toThrow();
  expect(decisions.current()).toEqual(b);
  await decisions.respond(b.id, "discard");
  await Promise.resolve();
  await Promise.resolve();
  expect(decisions.inspect(first.operationId)).toMatchObject({
    state: "succeeded",
    value: "cancel",
  });
  expect(decisions.inspect(second.operationId)).toMatchObject({
    state: "succeeded",
    value: "discard",
  });
});

test("closing a target invalidates its queued decision", async () => {
  const decisions = createDecisions();
  const { operationId } = (await decisions.run((ask) => ask(request))) as { operationId: string };
  decisions.invalidate((decision) => decision.target === "report:a");
  await Promise.resolve();
  await Promise.resolve();
  expect(decisions.current()).toBeUndefined();
  expect(decisions.inspect(operationId)).toMatchObject({
    state: "failed",
    error: { code: "context_unavailable" },
  });
});
