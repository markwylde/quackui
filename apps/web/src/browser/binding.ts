import { PASSWORD_CHANGE_REQUIRED, type Role, type User } from "@quackui/shared";
import { useLayoutEffect } from "react";
import { z } from "zod";
import { hasRole } from "@/auth";
import { available, browserCommands, CommandError, unavailable } from "./commands";

export function commandBinding<T>() {
  let current: T | undefined;
  function bind(value: T) {
    if (value == null) return;
    current = value;
    return () => {
      if (current === value) current = undefined;
    };
  }
  return {
    get: () => current,
    useBinding(value: T) {
      // biome-ignore lint/correctness/useExhaustiveDependencies: bind is fixed for the lifetime of this registry binding
      useLayoutEffect(() => bind(value), [value]);
    },
  };
}

let restricted = () => false;

/** While this says the session must change its password, only `whileRestricted` commands can run. */
export function restrictCommands(when: () => boolean) {
  restricted = when;
}

export function commandsFor<T>(
  binding: { get: () => T | undefined },
  readiness: (context: T) => ReturnType<typeof unavailable> = () => available,
  /** The context these commands need, named in help and in the unavailable reason. */
  needs?: { context: string; open: string },
) {
  return function define<S extends z.ZodType>(
    id: string,
    schema: S,
    summary: string,
    result:
      | string
      | {
          description: string;
          schema: z.ZodType;
          notes?: readonly string[];
          relatedCommands?: readonly string[];
        },
    effects: string,
    example: z.input<S> | string,
    execute: (context: T, input: z.output<S>) => unknown,
    requirements: {
      role?: Role;
      user?: (context: T) => User | null | undefined;
      whileRestricted?: boolean;
    } = {},
  ) {
    browserCommands.register(
      id,
      schema,
      {
        summary,
        ...(typeof result === "string"
          ? { result }
          : {
              result: result.description,
              resultSchema: z.toJSONSchema(result.schema, { unrepresentable: "any" }),
              notes: result.notes,
              relatedCommands: result.relatedCommands,
            }),
        effects,
        examples: [example],
        prerequisites:
          [
            needs?.context,
            requirements.role ? `Signed in as ${requirements.role} or higher` : undefined,
          ]
            .filter(Boolean)
            .join("; ") || "App ready",
      },
      (input) => {
        const context = binding.get();
        if (!context) throw new CommandError("context_unavailable", "The command context ended.");
        return execute(context, input);
      },
      () => {
        if (restricted() && !requirements.whileRestricted)
          return unavailable(PASSWORD_CHANGE_REQUIRED, "Change your password first.");
        const context = binding.get();
        if (!context)
          return unavailable("context_unavailable", needs?.open ?? "Open the required workspace.");
        if (requirements.role) {
          const user = requirements.user?.(context);
          if (!user) return unavailable("unauthenticated", "Sign in first.");
          if (!hasRole(user, requirements.role))
            return unavailable("forbidden", `This command requires the ${requirements.role} role.`);
        }
        return readiness(context);
      },
    );
  };
}
