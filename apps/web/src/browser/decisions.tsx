import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { localId } from "@/lib/id";
import { CommandError, describeCommandError } from "./commands";

type Choice = { id: string; label: string; danger?: boolean };
type Request = {
  title: string;
  detail?: string;
  target: string;
  choices: Choice[];
  perform?: (choice: string) => Promise<unknown>;
};
type Decision = Omit<Request, "perform"> & {
  id: string;
  dialogId: string;
  operationId?: string;
  busy?: boolean;
  error?: string;
};
export type Prompt = (request: Request) => Promise<string>;
type Operation =
  | { state: "pending" }
  | { state: "succeeded"; value: unknown }
  | { state: "failed"; error: { code: string; message: string; details?: unknown } };

export function createDecisions() {
  const queue: {
    decision: Decision;
    perform?: Request["perform"];
    resolve: (choice: string) => void;
    reject: (error: Error) => void;
  }[] = [];
  const operations = new Map<string, Operation>();
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };

  function trimOperations() {
    if (operations.size < 100) return;
    const finished = [...operations].find(([, value]) => value.state !== "pending");
    if (finished) operations.delete(finished[0]);
  }

  function ask(request: Request, operationId?: string) {
    return new Promise<string>((resolve, reject) => {
      const { perform, ...shape } = request;
      const id = localId();
      queue.push({
        decision: { ...shape, id, dialogId: id, operationId },
        perform,
        resolve,
        reject,
      });
      emit();
    });
  }

  function invalidate(predicate: (decision: Decision) => boolean) {
    for (let i = queue.length - 1; i >= 0; i--) {
      const entry = queue[i];
      if (entry && predicate(entry.decision)) {
        queue.splice(i, 1);
        entry.reject(new CommandError("context_unavailable", "The decision context ended."));
      }
    }
    emit();
  }

  return {
    ask,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    current: () => queue[0]?.decision,
    invalidate,
    async respond(id: string, choice: string) {
      const entry = queue[0];
      if (!entry || entry.decision.id !== id || entry.decision.busy)
        throw new CommandError(
          "decision_unavailable",
          "This decision is no longer open, is still queued, or is being applied.",
        );
      if (!entry.decision.choices.some((option) => option.id === choice))
        throw new CommandError("invalid_input", "Choose one of the listed options.");
      if (entry.perform && choice !== "cancel") {
        entry.decision = { ...entry.decision, busy: true, error: undefined };
        emit();
        try {
          await entry.perform(choice);
        } catch (error) {
          entry.decision = {
            ...entry.decision,
            busy: false,
            id: localId(),
            error: describeCommandError(error).message,
          };
          emit();
          return;
        }
      }
      if (queue[0] !== entry) return;
      queue.shift();
      entry.resolve(choice);
      emit();
    },
    inspect(id: string) {
      const outcome = operations.get(id);
      if (!outcome) throw new CommandError("operation_not_found", "This operation is unavailable.");
      const decision = queue.find((entry) => entry.decision.operationId === id)?.decision;
      return {
        ...outcome,
        decision,
        canAnswer: !!decision && decision === queue[0]?.decision && !decision.busy,
      };
    },
    run(action: (prompt: Prompt) => unknown) {
      const operationId = localId();
      let signal: (value: { state: "pending"; operationId: string }) => void = () => {};
      const pending = new Promise<{ state: "pending"; operationId: string }>((resolve) => {
        signal = resolve;
      });
      const settled = Promise.resolve().then(() =>
        action((request) => {
          trimOperations();
          operations.set(operationId, { state: "pending" });
          signal({ state: "pending", operationId });
          return ask(request, operationId);
        }),
      );
      void settled.then(
        (value) => {
          if (operations.has(operationId))
            operations.set(operationId, { state: "succeeded", value });
        },
        (error) => {
          if (operations.has(operationId))
            operations.set(operationId, {
              state: "failed",
              error: describeCommandError(error),
            });
        },
      );
      return Promise.race([pending, settled]);
    },
  };
}

const DecisionContext = createContext<ReturnType<typeof createDecisions> | null>(null);

export function useDecisions() {
  const decisions = useContext(DecisionContext);
  if (!decisions) throw new Error("Missing decision provider");
  return decisions;
}

export function DecisionProvider({ children }: { children: ReactNode }) {
  const decisions = useMemo(createDecisions, []);
  const decision = useSyncExternalStore(decisions.subscribe, decisions.current);
  useEffect(() => () => decisions.invalidate(() => true), [decisions]);
  const cancel = decision?.choices.find((choice) => choice.id === "cancel");
  return (
    <DecisionContext.Provider value={decisions}>
      {children}
      {decision && (
        <Dialog
          key={decision.dialogId}
          open
          title={decision.title}
          description={decision.detail}
          onOpenChange={(open) => {
            if (!open && cancel && !decision.busy)
              void decisions.respond(decision.id, cancel.id).catch(() => {});
          }}
        >
          {decision.error && <Alert>{decision.error}</Alert>}
          <DialogActions>
            {decision.choices.map((choice) => (
              <Button
                key={choice.id}
                variant={choice.danger ? "danger" : choice.id === "cancel" ? "outline" : "primary"}
                disabled={decision.busy}
                onClick={() => void decisions.respond(decision.id, choice.id).catch(() => {})}
              >
                {choice.label}
              </Button>
            ))}
          </DialogActions>
        </Dialog>
      )}
    </DecisionContext.Provider>
  );
}

export function askToDelete(
  prompt: Prompt,
  target: string,
  title: string,
  detail: string,
  label: string,
  perform?: () => Promise<unknown>,
) {
  return prompt({
    target,
    title,
    detail,
    perform,
    choices: [
      { id: "cancel", label: "Cancel" },
      { id: "delete", label, danger: true },
    ],
  });
}
