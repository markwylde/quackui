import { attributeValueFits, type User, type UserAttributeValues } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { parseValues } from "@/components/access/RowSecurityDialog";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import { ATTRIBUTES_KEY, userAttributesKey } from "@/lib/keys";
import { PreviewSection } from "@/shell/ListPreview";

const message = (err: unknown) => (err instanceof ApiError ? err.message : "Something went wrong");

function useSetValues(userId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { attributeId: string; values: UserAttributeValues["values"] }) =>
      api.setUserAttribute(userId, v.attributeId, { values: v.values }),
    onSuccess: async (data) => {
      qc.setQueryData(userAttributesKey(userId), data);
      await qc.invalidateQueries({ queryKey: ATTRIBUTES_KEY });
    },
  });
}

/** A user's attribute values (File › Users); those set by single sign-on can only be removed. */
export function UserAttributes({ user }: { user: User }) {
  const q = useQuery({
    queryKey: userAttributesKey(user.id),
    queryFn: () => api.userAttributes(user.id),
  });
  const [editing, setEditing] = useState<UserAttributeValues | null>(null);
  const set = useSetValues(user.id);
  const list = q.data ?? [];
  const error = q.error ?? set.error;
  return (
    <>
      <PreviewSection
        title="Attributes"
        empty={q.isPending ? "Loading…" : "No attributes defined."}
      >
        {list.length
          ? list.map((a) => (
              <div
                key={a.attributeId}
                className="flex items-center justify-between gap-3 text-[12.5px]"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="flex items-center gap-1.5 truncate text-fg">
                    {a.name}
                    {a.claim !== null && (
                      <Badge tone="blue">
                        <span className="sr-only">Set by single sign-on: </span>SSO
                      </Badge>
                    )}
                  </span>
                  <span className="truncate text-xs text-fg-3" title={a.values.join(", ")}>
                    {a.values.length ? a.values.join(", ") : "No value"}
                  </span>
                </span>
                {a.claim === null ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Edit ${a.name}`}
                    onClick={() => setEditing(a)}
                  >
                    Edit
                  </Button>
                ) : (
                  a.values.length > 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${a.name}`}
                      title="Removed until their next single sign-on"
                      disabled={set.isPending}
                      onClick={() => set.mutate({ attributeId: a.attributeId, values: [] })}
                    >
                      Remove
                    </Button>
                  )
                )}
              </div>
            ))
          : undefined}
      </PreviewSection>
      {error && <Alert>{message(error)}</Alert>}
      {editing && <ValuesDialog user={user} attribute={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ValuesDialog({
  user,
  attribute,
  onClose,
}: {
  user: User;
  attribute: UserAttributeValues;
  onClose: () => void;
}) {
  const [text, setText] = useState(attribute.values.map(String).join("\n"));
  const [problem, setProblem] = useState<string | null>(null);
  const set = useSetValues(user.id);
  const submit = () => {
    setProblem(null);
    const values = text.trim() ? parseValues(attribute.kind, text) : [];
    if (typeof values === "string") return setProblem(values);
    const wrong = values.find((v) => !attributeValueFits(attribute.kind, v));
    if (wrong !== undefined)
      return setProblem(
        attribute.kind === "number"
          ? `“${wrong}” isn’t a whole number that can be compared exactly`
          : `“${wrong}” can’t be used`,
      );
    set.mutate({ attributeId: attribute.attributeId, values }, { onSuccess: onClose });
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`${attribute.name} of ${user.displayName}`}
      description="Row rules that use this attribute apply the new values from their next request."
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {(problem || set.error) && <Alert>{problem ?? message(set.error)}</Alert>}
        <Field
          label="Values (one per line)"
          id="attribute-values"
          hint="Leave empty to remove them."
        >
          <textarea
            id="attribute-values"
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="min-h-14 w-full border border-line bg-surface px-2 py-1 font-mono text-xs"
          />
        </Field>
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={set.isPending}>
            Save values
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
