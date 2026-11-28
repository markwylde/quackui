import { ALIAS_PATTERN, type mergeModelDrafts } from "@quackui/shared";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";

export type MergeChoices = NonNullable<Parameters<typeof mergeModelDrafts>[3]>;
type Conflict = ReturnType<typeof mergeModelDrafts>["conflicts"][number];

function formatValue(value: unknown): string {
  if (value === undefined || value === null) return "Removed";
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

export function ModelMergeReview({
  conflicts,
  aliases,
  choices,
  onChoice,
}: {
  conflicts: Conflict[];
  aliases: string[];
  choices: MergeChoices;
  onChoice: (key: string, value: MergeChoices[string]) => void;
}) {
  return (
    <ul className="mt-2 divide-y divide-line">
      {conflicts.map((conflict, i) => (
        <li key={conflict.key} className="py-2">
          <p className="mb-1 font-medium">{conflict.label}</p>
          {conflict.kind === "alias" ? (
            <AliasChoice
              id={`merge-alias-${i}`}
              aliases={aliases}
              onAlias={(alias) => onChoice(conflict.key, { alias })}
              onDiscard={() => onChoice(conflict.key, "published")}
            />
          ) : (
            <>
              <div className="grid gap-2 sm:grid-cols-2">
                <details className="min-w-0">
                  <summary className="cursor-pointer">My edits</summary>
                  <pre className="max-h-32 overflow-auto text-xs">
                    {formatValue(conflict.local)}
                  </pre>
                </details>
                <details className="min-w-0">
                  <summary className="cursor-pointer">Latest version</summary>
                  <pre className="max-h-32 overflow-auto text-xs">
                    {formatValue(conflict.published)}
                  </pre>
                </details>
              </div>
              <div className="mt-1 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  aria-pressed={choices[conflict.key] === "local"}
                  onClick={() => onChoice(conflict.key, "local")}
                >
                  Keep my edits
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  aria-pressed={choices[conflict.key] === "published"}
                  onClick={() => onChoice(conflict.key, "published")}
                >
                  Keep latest version
                </Button>
              </div>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

function AliasChoice({
  id,
  aliases,
  onAlias,
  onDiscard,
}: {
  id: string;
  aliases: string[];
  onAlias: (alias: string) => void;
  onDiscard: () => void;
}) {
  const [alias, setAlias] = useState("");
  const valid = ALIAS_PATTERN.test(alias) && !aliases.includes(alias);
  return (
    <div className="space-y-2">
      <Field id={id} label="New alias for my source">
        <Input id={id} value={alias} onChange={(e) => setAlias(e.target.value)} />
      </Field>
      {alias && !valid && (
        <p>Use an unused lowercase alias with letters, numbers, or underscores.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={!valid} onClick={() => onAlias(alias)}>
          Keep my source with new alias
        </Button>
        <Button size="sm" variant="outline" onClick={onDiscard}>
          Discard my source
        </Button>
      </div>
    </div>
  );
}
