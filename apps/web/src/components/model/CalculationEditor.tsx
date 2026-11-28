import {
  Analyzer,
  FUNCTION_NAMES,
  labelResolver,
  modelEnv,
  namedFields,
  toIds,
  toLabels,
} from "@quackui/formula";
import {
  CALC_LIMITS,
  type Calculation,
  type ModelDefinition,
  newCalculationId,
} from "@quackui/shared";
import { useId, useMemo, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

const KIND_LABEL = { number: "Number", text: "Text", date: "Date", boolean: "True/false" } as const;

export type CalculationScope = "model" | "report";

/**
 * Create or change one calculation: a label, a role and a formula written with field labels
 * in brackets. The formula is checked as you type, showing its result type or the problem;
 * Save is offered only for a formula that checks. Read-only shows the formula and nothing else.
 */
export function CalculationEditor({
  model,
  scope,
  initial,
  others,
  onSave,
  onClose,
  readOnly,
  refusal,
  onDelete,
  kinds,
}: {
  /** Measure column kinds from the source catalogs, when known. */
  kinds?: Record<string, "text" | "number" | "date" | "boolean" | null>;
  /** Offers Delete; returns a refusal message when it can't be deleted (for example, in use). */
  onDelete?: () => string | undefined;
  model: ModelDefinition;
  scope: CalculationScope;
  /** The calculation being changed; undefined creates one. */
  initial?: Calculation;
  /** Report calculations in scope besides the model's (for a report editor). */
  others?: readonly Calculation[];
  /** Returns a refusal message when the edit can't be applied (for example, in use). */
  onSave: (c: Calculation) => string | undefined;
  onClose: () => void;
  readOnly?: boolean;
  /** A problem to show on open, such as a saved formula that no longer checks. */
  refusal?: string;
}) {
  const id = useId();
  const extra = useMemo(
    () => (others ?? []).filter((c) => c.id !== initial?.id),
    [others, initial?.id],
  );
  // The model without the calculation being edited, so its own old formula isn't in scope.
  const base = useMemo(
    () =>
      scope === "model"
        ? { ...model, calculations: (model.calculations ?? []).filter((c) => c.id !== initial?.id) }
        : model,
    [model, scope, initial?.id],
  );
  const fields = useMemo(() => namedFields(base, extra), [base, extra]);
  const [label, setLabel] = useState(initial?.label ?? "");
  const [role, setRole] = useState<Calculation["role"]>(initial?.role ?? "measure");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [text, setText] = useState(() => (initial ? toLabels(initial.formula, fields) : ""));
  const [error, setError] = useState(refusal);
  const area = useRef<HTMLTextAreaElement>(null);

  const selfId = initial?.id ?? "__draft__";
  const result = useMemo(() => {
    if (!text.trim()) return null;
    const env = modelEnv(base, { extra, columnKind: (m) => kinds?.[m.id] ?? null });
    const analyzer = new Analyzer(env, labelResolver(fields));
    return analyzer.check(text, role, selfId);
  }, [text, role, base, extra, fields, selfId, kinds]);
  const trimmed = label.trim();
  const labelClash = fields.some(
    (f) => f.id !== initial?.id && f.label.trim().toLowerCase() === trimmed.toLowerCase(),
  );
  const blocked = !trimmed
    ? "Give the calculation a name"
    : labelClash
      ? `Another field is already called "${trimmed}"`
      : !result
        ? "Write a formula"
        : !result.ok
          ? result.error.message
          : null;

  const insert = (snippet: string) => {
    const el = area.current;
    const at = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = text.slice(0, at) + snippet + text.slice(end);
    setText(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + snippet.length, at + snippet.length);
    });
  };

  const save = () => {
    if (blocked || readOnly) return;
    const formula = toIds(text, fields);
    if (formula === null) return setError("This formula can't be read");
    const prefix = scope === "model" ? "mc:" : "rc:";
    const taken = [
      ...fields.map((f) => f.id),
      ...model.tables.map((t) => t.id),
      ...model.joins.map((j) => j.id),
      ...model.hierarchies.map((h) => h.id),
    ];
    const c: Calculation = {
      id: initial?.id ?? newCalculationId(prefix, trimmed, new Set(taken)),
      label: trimmed,
      role,
      formula,
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(initial?.folder ? { folder: initial.folder } : {}),
    };
    const refused = onSave(c);
    if (refused) setError(refused);
    else onClose();
  };

  const title = readOnly
    ? (initial?.label ?? "Calculation")
    : initial
      ? `Edit ${initial.label}`
      : "New calculation";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={title} wide>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="grid grid-cols-[1fr_10rem] gap-3">
          <Field label="Name" id={`${id}-label`}>
            <Input
              id={`${id}-label`}
              value={label}
              readOnly={readOnly}
              maxLength={200}
              autoFocus={!readOnly}
              onChange={(e) => setLabel(e.target.value)}
            />
          </Field>
          <Field label="Role" id={`${id}-role`}>
            <Select
              id={`${id}-role`}
              value={role}
              disabled={readOnly}
              onChange={(e) => setRole(e.target.value as Calculation["role"])}
            >
              <option value="measure">Measure</option>
              <option value="dimension">Dimension</option>
            </Select>
          </Field>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-formula`} className="text-xs font-medium text-fg-2">
            Formula
          </label>
          <textarea
            ref={area}
            id={`${id}-formula`}
            rows={5}
            spellCheck={false}
            readOnly={readOnly}
            maxLength={CALC_LIMITS.formulaChars}
            aria-invalid={!!result && !result.ok}
            aria-describedby={`${id}-check`}
            className="w-full rounded-sm border border-field bg-surface p-2 font-mono text-[13px] text-fg focus:border-fg-4 focus:outline-2 focus:outline-accent/60"
            placeholder={
              role === "measure"
                ? "[Net amount] / [Quantity]"
                : 'if([List price] >= 100, "Premium", "Standard")'
            }
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(undefined);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                save();
              }
            }}
          />
          <p id={`${id}-check`} role="status" className="min-h-4 text-xs">
            {!result ? (
              <span className="text-fg-4">Name fields in brackets. Ctrl+Enter saves.</span>
            ) : result.ok ? (
              <span className="text-fg-3">
                {role === "measure" ? "Measure" : "Dimension"} · {KIND_LABEL[result.analysis.kind]}
              </span>
            ) : (
              <span className="text-bad">
                {result.error.message}
                {text.trim() ? ` (at character ${result.error.start + 1})` : ""}
              </span>
            )}
          </p>
        </div>
        {!readOnly && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Insert a field" id={`${id}-field`}>
              <Select
                id={`${id}-field`}
                value=""
                onChange={(e) => {
                  const f = fields.find((x) => x.id === e.target.value);
                  if (f) insert(toLabels(`[${f.id}]`, fields));
                }}
              >
                <option value="">Choose…</option>
                {fields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.table ? `${f.table} › ${f.label}` : f.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Insert a function" id={`${id}-fn`}>
              <Select
                id={`${id}-fn`}
                value=""
                onChange={(e) => e.target.value && insert(`${e.target.value}(`)}
              >
                <option value="">Choose…</option>
                {FUNCTION_NAMES.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        )}
        <Field label="Description" id={`${id}-description`}>
          <Input
            id={`${id}-description`}
            value={description}
            readOnly={readOnly}
            maxLength={1000}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        {error && <Alert>{error}</Alert>}
        <DialogActions
          start={
            onDelete && initial && !readOnly ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const refused = onDelete();
                  if (refused) setError(refused);
                  else onClose();
                }}
              >
                Delete
              </Button>
            ) : undefined
          }
        >
          <Button type="button" variant="outline" onClick={onClose}>
            {readOnly ? "Close" : "Cancel"}
          </Button>
          {!readOnly && (
            <Button type="submit" disabled={!!blocked} title={blocked ?? undefined}>
              {initial ? "Save calculation" : "Add calculation"}
            </Button>
          )}
        </DialogActions>
      </form>
    </Dialog>
  );
}
