import {
  ANY_CASE,
  checkFilter,
  type FieldInfo,
  reportFieldIndex,
  valueLabel,
  withCalculations,
} from "@quackui/report";
import {
  CASE_OPS,
  FILTER_OPS,
  type Filter,
  type FilterOp,
  type FilterValue,
  isNumberText,
  type ModelDefinition,
  OP_ARITY,
  PROMPT_OPS,
  periodLabel,
  type ReportFilter,
} from "@quackui/shared";
import { useQuery } from "@tanstack/react-query";
import { Filter as FilterIcon, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useReportCalculations } from "./calculations-context";
import { FieldPicker, readDrag, useFlash } from "./DropZone";
import { type FieldRef, resolveField } from "./edit";
import { PeriodInput } from "./periods";
import { useReportId } from "./report-id";

export const OP_LABEL: Record<FilterOp, string> = {
  eq: "is",
  ne: "is not",
  in: "is one of",
  not_in: "is none of",
  lt: "less than",
  lte: "at most",
  gt: "more than",
  gte: "at least",
  between: "between",
  contains: "contains",
  starts_with: "starts with",
  is_null: "is empty",
  not_null: "is not empty",
  in_period: "in period",
};

const ORDER = new Set(["lt", "lte", "gt", "gte", "between"]);

/** Operators that fit a field's kind; "in period" only on date dimensions. */
export function opsFor(
  kind: FieldInfo["kind"],
  prompt = false,
  role: FieldInfo["role"] = "dimension",
): FilterOp[] {
  return (prompt ? PROMPT_OPS : FILTER_OPS).filter((op) => {
    if (op === "in_period") return kind === "date" && role === "dimension";
    if ((op === "contains" || op === "starts_with") && kind !== "text") return false;
    if (ORDER.has(op) && kind === "boolean") return false;
    return true;
  });
}

export function describeFilter(f: Filter, label: (id: string) => string): string {
  if (f.op === "in_period") {
    const token = f.values?.[0];
    return `${label(f.field)} in ${typeof token === "string" ? periodLabel(token).replace(/^(\w)/, (c) => c.toLowerCase()) : "a period"}`;
  }
  const vals = (f.values ?? []).map((v) => valueLabel(v));
  const shown =
    vals.length > 3
      ? `${vals.slice(0, 3).join(", ")} +${vals.length - 3}`
      : vals.join(f.op === "between" ? " and " : ", ");
  return `${label(f.field)} ${OP_LABEL[f.op]}${shown ? ` ${shown}` : ""}${f.ignoreCase ? ANY_CASE : ""}`;
}

/** Distinct values of a dimension, for checklists and pickers. */
export function useDimensionValues(modelId: string, field: string, enabled: boolean) {
  const calculations = useReportCalculations();
  const reportId = useReportId();
  // The spec carries the report calculations the field needs (design D5).
  const spec = withCalculations(
    { dimensions: [field], measures: [], filters: [], sort: [{ field, dir: "asc" }], limit: 500 },
    { calculations: [...calculations] },
  );
  // The open model version (shared with the report's own query): a new version, such as an
  // edited model calculation, lists fresh values.
  const model = useQuery({
    queryKey: ["model", modelId],
    queryFn: () => api.getModel(modelId),
    staleTime: Number.POSITIVE_INFINITY,
    enabled,
  });
  const version = model.data?.model.currentVersion ?? null;
  return useQuery({
    queryKey: ["values", modelId, version, field, spec.calculations ?? null],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      const r = await api.runQuery(modelId, spec, { signal, ...(reportId ? { reportId } : {}) });
      return {
        values: r.rows.map((row) => row[0] ?? null).filter((v): v is FilterValue => v !== null),
        more: r.truncated,
        masked: !!r.columns[0]?.masked,
      };
    },
  });
}

export const parseOne = (kind: FieldInfo["kind"], s: string): FilterValue | undefined => {
  const t = s.trim();
  if (t === "") return undefined;
  if (kind === "number") {
    const n = Number(t);
    // Decided on the text: converting it first could round it to a safe integer.
    const text = t
      .replace(/^\+(?=[\d.])/, "")
      .replace(/^(-?)0+(?=\d)/, "$1")
      .replace(/^(-?)\./, "$10.")
      .replace(/\.$/, "");
    if (isNumberText(text) && !(/^-?\d+$/.test(text) && Number.isSafeInteger(n))) return text;
    return Number.isFinite(n) ? n : t;
  }
  if (kind === "boolean") return t === "true" ? true : t === "false" ? false : t;
  return t;
};

/** Inputs for a filter's values, shaped by the field's kind and the operator's arity. */
export function ValuesInput({
  modelId,
  field,
  op,
  values,
  onChange,
  timeZone,
}: {
  modelId: string;
  field: FieldInfo;
  op: FilterOp;
  values: FilterValue[];
  onChange: (v: FilterValue[]) => void;
  /** Zone the period preview resolves in: the report's. */
  timeZone?: string;
}) {
  const [min, max] = OP_ARITY[op];
  const listOps = op === "eq" || op === "ne" || op === "in" || op === "not_in";
  const fromList =
    field.role === "dimension" && (field.kind === "text" || field.kind === "boolean") && listOps;
  const opts = useDimensionValues(modelId, field.id, fromList);
  const [search, setSearch] = useState("");
  /** What was typed in each input, shown while it still means the input's value. */
  const [typed, setTyped] = useState<Record<number, string>>({});
  if (max === 0) return null;
  if (op === "in_period")
    return (
      <PeriodInput
        label={field.label}
        value={typeof values[0] === "string" ? values[0] : undefined}
        timeZone={timeZone}
        onChange={(token) => onChange(token ? [token] : [])}
      />
    );
  if (fromList && opts.data?.masked)
    return (
      <p className="text-xs text-fg-3">
        Values of {field.label} are masked for you, so it can’t be used in a filter.
      </p>
    );
  if (fromList) {
    const all = field.kind === "boolean" ? [true, false] : (opts.data?.values ?? []);
    if (max === 1)
      return (
        <Select
          aria-label={`${field.label} value`}
          value={values[0] === undefined ? "" : JSON.stringify(values[0])}
          onChange={(e) =>
            onChange(e.target.value ? [JSON.parse(e.target.value) as FilterValue] : [])
          }
          className="h-8"
        >
          <option value="">
            {opts.isPending && field.kind !== "boolean" ? "Loading…" : "Choose…"}
          </option>
          {all.map((v) => (
            <option key={JSON.stringify(v)} value={JSON.stringify(v)}>
              {valueLabel(v)}
            </option>
          ))}
        </Select>
      );
    const chosen = new Set(values.map((v) => JSON.stringify(v)));
    const shown = all.filter((v) => valueLabel(v).toLowerCase().includes(search.toLowerCase()));
    return (
      <div className="rounded-md border border-stone-200">
        {all.length > 10 && (
          <input
            aria-label={`Search ${field.label} values`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search values"
            className="h-8 w-full border-b border-stone-200 px-2 text-sm focus:outline-none dark:border-field dark:focus:border-accent-rule"
          />
        )}
        <ul aria-label={`${field.label} values`} className="max-h-48 overflow-auto p-1">
          {opts.isPending && field.kind !== "boolean" && (
            <li className="px-1 text-xs text-stone-400">Loading values…</li>
          )}
          {shown.map((v) => {
            const k = JSON.stringify(v);
            return (
              <li key={k}>
                <label className="flex items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-stone-50">
                  <input
                    type="checkbox"
                    checked={chosen.has(k)}
                    onChange={(e) =>
                      onChange(
                        e.target.checked
                          ? [...values, v]
                          : values.filter((x) => JSON.stringify(x) !== k),
                      )
                    }
                  />
                  {valueLabel(v)}
                </label>
              </li>
            );
          })}
        </ul>
        {opts.data?.more && (
          <p className="px-2 pb-1 text-[11px] text-stone-400">Showing the first 500 values.</p>
        )}
      </div>
    );
  }
  const type = field.kind === "number" ? "number" : field.kind === "date" ? "date" : "text";
  if (max > 2)
    return (
      <Input
        aria-label={`${field.label} values`}
        placeholder="Comma-separated values"
        defaultValue={values.map(String).join(", ")}
        onChange={(e) =>
          onChange(
            e.target.value
              .split(",")
              .map((s) => parseOne(field.kind, s))
              .filter((v): v is FilterValue => v !== undefined),
          )
        }
        className="h-8"
      />
    );
  return (
    <div className="flex items-center gap-2">
      {Array.from({ length: Math.max(min, max) }, (_, i) => (
        <Input
          // biome-ignore lint/suspicious/noArrayIndexKey: value slots are positional
          key={i}
          // A number input can't show NaN or an infinity.
          type={type === "number" && !Number.isFinite(Number(values[i] ?? 0)) ? "text" : type}
          aria-label={
            max === 2 ? `${field.label} ${i === 0 ? "from" : "to"}` : `${field.label} value`
          }
          // "1.0" isn't rewritten as "1" while more digits are typed.
          value={
            typed[i] !== undefined && parseOne(field.kind, typed[i]) === values[i]
              ? typed[i]
              : String(values[i] ?? "")
          }
          onChange={(e) => {
            setTyped({ ...typed, [i]: e.target.value });
            const next = [...values];
            const v = parseOne(field.kind, e.target.value);
            if (v === undefined) next.splice(i, 1);
            else next[i] = v;
            onChange(next.slice(0, max));
          }}
          className="h-8"
        />
      ))}
    </div>
  );
}

/** Edits one filter: operator, values and, for report filters, whether it is a prompt. */
export function FilterDialog({
  open,
  onClose,
  initial,
  model,
  modelId,
  allowPrompt,
  onSave,
  fields,
  timeZone,
}: {
  /** The editor's field index, with measure column kinds when known. */
  fields?: Map<string, FieldInfo>;
  timeZone?: string;
  open: boolean;
  onClose: () => void;
  initial: ReportFilter;
  model: ModelDefinition;
  modelId: string;
  allowPrompt: boolean;
  onSave: (f: ReportFilter) => void;
}) {
  const calcs = useReportCalculations();
  const field = (fields ?? reportFieldIndex(model, { calculations: [...calcs] })).get(
    initial.field,
  );
  const [f, setF] = useState<ReportFilter>(initial);
  if (!field) return null;
  const isPrompt = !!f.prompt;
  const ops = opsFor(field.kind, isPrompt, field.role);
  const bad = checkFilter(f, field, isPrompt);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={`Filter on ${field.label}`}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!bad) onSave(f);
        }}
      >
        <div className="text-sm">
          <span className="mb-1 block text-xs font-medium text-stone-600">Condition</span>
          <Select
            aria-label="Condition"
            value={f.op}
            onChange={(e) => {
              const op = e.target.value as FilterOp;
              const [, max] = OP_ARITY[op];
              // Periods and plain values don't share a shape.
              const keep = (op === "in_period") === (f.op === "in_period");
              // A new period filter starts as the picker's default, Last 30 days.
              const fresh = op === "in_period" ? ["last:30:day"] : [];
              // A condition newly made a text search ignores case; between the two the choice
              // stays, and no other condition carries one.
              const { ignoreCase: was, ...rest } = f;
              const ignoreCase =
                CASE_OPS.includes(op) && (CASE_OPS.includes(f.op) ? was === true : true);
              setF({
                ...rest,
                op,
                values: keep ? (f.values ?? []).slice(0, max) : fresh,
                ...(ignoreCase ? { ignoreCase: true } : {}),
              });
            }}
          >
            {ops.map((op) => (
              <option key={op} value={op}>
                {OP_LABEL[op]}
              </option>
            ))}
          </Select>
        </div>
        <div className="text-sm">
          <span className="mb-1 block text-xs font-medium text-stone-600">
            {isPrompt ? "Default (optional)" : "Values"}
          </span>
          <ValuesInput
            modelId={modelId}
            field={field}
            op={f.op}
            values={f.values ?? []}
            onChange={(values) => setF({ ...f, values })}
            timeZone={timeZone}
          />
          {CASE_OPS.includes(f.op) && (
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!f.ignoreCase}
                onChange={(e) => {
                  const { ignoreCase: _drop, ...rest } = f;
                  setF(e.target.checked ? rest : { ...rest, ignoreCase: true });
                }}
              />
              Match case
            </label>
          )}
          {f.op === "in_period" && (
            <p className="mt-1 text-[11px] text-fg-3">
              Dates use the report’s time zone ({timeZone ?? "UTC"}). Timestamps are compared by
              their UTC day.
            </p>
          )}
        </div>
        {allowPrompt && (
          <div className="space-y-2 rounded-md bg-stone-50 p-2">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={isPrompt}
                onChange={(e) => {
                  if (!e.target.checked) {
                    const { prompt: _drop, ...rest } = f;
                    setF(rest);
                  } else
                    setF({
                      ...f,
                      op: (PROMPT_OPS as readonly string[]).includes(f.op) ? f.op : "eq",
                      prompt: { label: field.label, required: false },
                    });
                }}
              />
              Ask the viewer (prompt)
            </label>
            {f.prompt && (
              <>
                <Input
                  aria-label="Prompt label"
                  value={f.prompt.label}
                  onChange={(e) =>
                    setF({
                      ...f,
                      prompt: {
                        ...(f.prompt as NonNullable<ReportFilter["prompt"]>),
                        label: e.target.value,
                      },
                    })
                  }
                  className="h-8"
                />
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={f.prompt.required}
                    onChange={(e) =>
                      setF({
                        ...f,
                        prompt: {
                          ...(f.prompt as NonNullable<ReportFilter["prompt"]>),
                          required: e.target.checked,
                        },
                      })
                    }
                  />
                  An answer is required
                </label>
              </>
            )}
          </div>
        )}
        {bad && <p className="text-xs text-red-700">{bad.message}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!!bad || (isPrompt && !f.prompt?.label.trim())}>
            Save filter
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A row of filter chips with a drop target and an "add filter" picker. */
export function FilterZone({
  name,
  filters,
  model,
  modelId,
  label,
  allowPrompt,
  measures,
  onChange,
  problems,
  measureRefusal = "Report filters take dimensions",
  fields,
  timeZone,
}: {
  fields?: Map<string, FieldInfo>;
  timeZone?: string;
  name: string;
  /** Why a measure can't be dropped here. */
  measureRefusal?: string;
  filters: ReportFilter[];
  model: ModelDefinition;
  modelId: string;
  label: (id: string) => string;
  allowPrompt: boolean;
  /** Measures the zone accepts (block measure filters); none for report filters. */
  measures: string[];
  onChange: (filters: ReportFilter[]) => void;
  problems?: Map<string, string>;
}) {
  const calcs = useReportCalculations();
  const [editing, setEditing] = useState<{ index: number; filter: ReportFilter } | null>(null);
  const [over, setOver] = useState(false);
  const [flash, setFlash] = useFlash();
  const start = (ref: FieldRef | null) => {
    if (!ref) return;
    const f = resolveField(ref, model, calcs);
    if (!f) return;
    if (f.role === "measure" && !measures.includes(f.id)) {
      setFlash(measureRefusal);
      return;
    }
    const id = `f${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
    setEditing({
      index: -1,
      filter: { id, field: f.id, op: f.role === "measure" ? "gt" : "in", values: [] },
    });
  };
  return (
    <section
      aria-label={name}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        start(readDrag(e));
      }}
      className={cn(
        "flex min-h-8 flex-wrap items-center gap-1 rounded-md border border-dashed px-1.5 py-1",
        over ? "border-duck-500 bg-duck-50" : "border-stone-200",
      )}
    >
      <FilterIcon className="size-3.5 text-stone-400" aria-hidden />
      <span className="mr-1 text-[11px] font-semibold tracking-[0.04em] text-fg-4 uppercase">
        {name}
      </span>
      {filters.map((f, i) => (
        <span
          key={f.id}
          className={cn(
            "inline-flex items-center gap-0.5 rounded-md border bg-white py-0.5 pr-0.5 pl-1.5 text-xs",
            problems?.has(f.id) ? "border-red-300 text-red-700" : "border-stone-200 text-stone-700",
          )}
          title={problems?.get(f.id)}
        >
          <button
            type="button"
            onClick={() => setEditing({ index: i, filter: f })}
            className="hover:underline"
          >
            {f.prompt ? `${f.prompt.label}?` : describeFilter(f, label)}
          </button>
          <button
            type="button"
            aria-label={`Remove filter ${f.prompt?.label ?? label(f.field)}`}
            onClick={() => onChange(filters.filter((x) => x.id !== f.id))}
            className="rounded p-0.5 text-stone-400 hover:bg-stone-100"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
      <FieldPicker
        model={model}
        accept={measures.length ? "any" : "dimension"}
        only={measures}
        label={`Add filter to ${name}`}
        onPick={start}
      />
      {flash && (
        <span role="status" className="w-full text-xs text-red-700">
          {flash}
        </span>
      )}
      {editing && (
        <FilterDialog
          fields={fields}
          timeZone={timeZone}
          open
          onClose={() => setEditing(null)}
          initial={editing.filter}
          model={model}
          modelId={modelId}
          allowPrompt={allowPrompt}
          onSave={(f) => {
            onChange(
              editing.index < 0
                ? [...filters, f]
                : filters.map((x, i) => (i === editing.index ? f : x)),
            );
            setEditing(null);
          }}
        />
      )}
    </section>
  );
}
