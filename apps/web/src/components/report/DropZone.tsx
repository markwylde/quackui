import { reportFieldIndex } from "@quackui/report";
import { type ModelDefinition, measureWithAggregation, parseMeasureRef } from "@quackui/shared";
import { Plus } from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { useReportCalculations } from "./calculations-context";
import { FIELD_MIME, type FieldRef } from "./edit";

type Accept = "dimension" | "measure" | "any";

/** Searchable list of model fields that a zone accepts; the keyboard path to every drop. */
export function FieldPicker({
  model,
  accept,
  label,
  onPick,
  only,
  available,
}: {
  model: ModelDefinition;
  accept: Accept;
  label: string;
  onPick: (ref: FieldRef) => void;
  /** Restrict the measures offered (block measure filters). */
  only?: string[];
  available?: (ref: FieldRef) => boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const reportCalcs = useReportCalculations();
  const calcs = [...(model.calculations ?? []), ...reportCalcs];
  const index = reportFieldIndex(model, { calculations: [...reportCalcs] });
  const measureMap = new Map(model.measures.map((m) => [m.id, m]));
  const dimMap = new Map(model.dimensions.map((d) => [d.id, d]));
  const match = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase());
  const options: (FieldRef & { label: string; hint: string })[] = [
    ...(accept !== "measure"
      ? model.hierarchies.map((h) => ({
          kind: "hierarchy" as const,
          id: h.id,
          label: h.label,
          hint: "hierarchy",
        }))
      : []),
    ...(accept !== "measure" || !only // dimensions go into Values aggregated
      ? model.dimensions.map((d) => ({
          kind: "dimension" as const,
          id: d.id,
          label: d.label,
          hint: d.table.table,
        }))
      : []),
    ...(accept !== "measure" || !only
      ? calcs
          .filter((c) => c.role === "dimension")
          .map((c) => ({
            kind: "dimension" as const,
            id: c.id,
            label: c.label,
            hint: "calculated",
          }))
      : []),
    ...(accept !== "dimension"
      ? only
        ? // The block's own measures, including other aggregations of a model measure.
          only.flatMap((id) => {
            const info = index.get(id);
            if (info?.role === "measure" && (info.calculation || info.dimension?.column === ""))
              return [{ kind: "measure" as const, id, label: info.label, hint: "calculated" }];
            const p = parseMeasureRef(id, measureMap, dimMap);
            if (!p) return [];
            const m = measureWithAggregation(p.measure, p.aggregation, id);
            return [{ kind: "measure" as const, id, label: m.label, hint: p.aggregation }];
          })
        : [
            ...model.measures.map((m) => ({
              kind: "measure" as const,
              id: m.id,
              label: m.label,
              hint: m.aggregation as string,
            })),
            ...calcs
              .filter((c) => c.role === "measure")
              .map((c) => ({
                kind: "measure" as const,
                id: c.id,
                label: c.label,
                hint: "calculated",
              })),
          ]
      : []),
  ].filter((o) => (match(o.label) || match(o.hint)) && (!available || available(o)));
  return (
    <div ref={ref} className="relative inline-block">
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-stone-300 px-1.5 text-xs text-stone-500 hover:border-stone-400 hover:text-stone-700"
      >
        <Plus className="size-3" /> Add
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={label}
          className="absolute top-7 left-0 z-30 w-64 rounded-lg border border-stone-200 bg-white p-1.5 shadow-lg"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            setOpen(false);
            trigger.current?.focus();
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: the picker opens to search
            autoFocus
            aria-label="Search fields"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search fields"
            className="mb-1 h-8 w-full rounded-md border border-stone-200 px-2 text-sm focus:border-stone-400 focus:outline-none dark:border-field dark:focus:border-accent-rule"
          />
          <ul aria-label="Fields to add" className="max-h-64 overflow-auto">
            {options.length === 0 && (
              <li className="px-2 py-1.5 text-xs text-stone-400">No matching fields</li>
            )}
            {options.map((o) => (
              <li key={`${o.kind}:${o.id}`}>
                <button
                  type="button"
                  onClick={() => {
                    onPick(o);
                    setOpen(false);
                    setQ("");
                    trigger.current?.focus();
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-stone-100"
                >
                  <span className="truncate">{o.label}</span>
                  <span className="shrink-0 text-[11px] text-stone-400">{o.hint}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function readDrag(e: DragEvent): FieldRef | null {
  try {
    const raw = e.dataTransfer.getData(FIELD_MIME);
    const v = raw ? (JSON.parse(raw) as FieldRef) : null;
    return v && typeof v.id === "string" && ["dimension", "measure", "hierarchy"].includes(v.kind)
      ? v
      : null;
  } catch {
    return null;
  }
}

/** Shows a refusal for a few seconds. */
export function useFlash(ms = 4000): [string | null, (m: string | null) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), ms);
    return () => clearTimeout(t);
  }, [msg, ms]);
  return [msg, setMsg];
}
