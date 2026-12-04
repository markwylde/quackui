import { z } from "zod";
import { ApiError } from "@/lib/api";

type Failure = { code: string; message: string; details?: unknown };
type Outcome = { ok: true; value: unknown } | { ok: false; error: Failure };
type Availability = { available: true } | { available: false; reason: Failure };
type Help = {
  summary: string;
  result: string;
  resultSchema?: object;
  notes?: readonly string[];
  relatedCommands?: readonly string[];
  effects: string;
  prerequisites: string;
  examples: readonly unknown[];
};
type Command = Help & {
  input: unknown;
  availability: () => Availability;
  run: (input: unknown) => unknown;
};

export class CommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export function describeCommandError(error: unknown): Failure {
  if (error instanceof CommandError || error instanceof ApiError) {
    return { code: error.code, message: error.message, details: error.details };
  }
  if (error instanceof z.ZodError) {
    return {
      code: "invalid_input",
      message: "Check the command input against its schema.",
      details: error.issues.map(issueDetail),
    };
  }
  return { code: "command_failed", message: "QuackUI could not complete the command." };
}

/** An input problem without the input itself; QuackUI's own rules (such as patterns) say what is wrong. */
const issueDetail = ({ code, path, message }: z.core.$ZodIssue) =>
  code === "custom" ? { code, path, message } : { code, path };

export const available = { available: true } as const;
export const unavailable = (code: string, message: string): Availability => ({
  available: false,
  reason: { code, message },
});
export const noInput = z.strictObject({});

export function createCommandRegistry() {
  const commands = new Map<string, Command>();

  function register<S extends z.ZodType>(
    id: string,
    schema: S,
    help: Help,
    run: (input: z.output<S>) => unknown,
    availability: () => Availability = () => available,
    input: unknown = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }),
  ) {
    if (commands.has(id)) throw new Error(`Duplicate browser command ${id}`);
    commands.set(id, {
      ...help,
      input,
      availability,
      run(raw) {
        const parsed = schema.safeParse(raw);
        if (!parsed.success) {
          throw new CommandError(
            "invalid_input",
            "Check the command input against its schema.",
            parsed.error.issues.map(issueDetail),
          );
        }
        return run(parsed.data);
      },
    });
  }

  function catalog() {
    return {
      version: 1,
      commands: Array.from(commands, ([id, command]) => ({
        id,
        summary: command.summary,
        ...command.availability(),
      })).sort((a, b) => a.id.localeCompare(b.id)),
    };
  }
  function detail(id: string) {
    const command = commands.get(id);
    if (!command) return null;
    const { run: _run, availability, ...help } = command;
    return structuredClone({ id, ...help, ...availability() });
  }
  function help(): ReturnType<typeof catalog>;
  function help(id: string): ReturnType<typeof detail>;
  function help(id?: string) {
    return id === undefined ? catalog() : detail(id);
  }

  const facade = Object.freeze({
    version: 1,
    help,
    async invoke(id: string, input: unknown = {}): Promise<Outcome> {
      const command = commands.get(id);
      if (!command) {
        return { ok: false, error: { code: "unknown_command", message: "Unknown command ID." } };
      }
      try {
        const status = command.availability();
        if (!status.available) return { ok: false, error: status.reason };
        const value = await command.run(input);
        return { ok: true, value: structuredClone(value) };
      } catch (error) {
        return { ok: false, error: structuredClone(describeCommandError(error)) };
      }
    },
  });

  return { register, facade };
}

export const browserCommands = createCommandRegistry();

declare global {
  interface Window {
    readonly quack: typeof browserCommands.facade;
  }
}

export function installBrowserCommands() {
  Object.defineProperty(window, "quack", { value: browserCommands.facade, configurable: true });
}
