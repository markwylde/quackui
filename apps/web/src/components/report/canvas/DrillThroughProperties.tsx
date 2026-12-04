/** A data block's drill-through setting: off, Show rows with its columns, or Open report. */
import {
  defaultThroughColumns,
  type FieldIndex,
  reachableTables,
  setDrillThrough,
  throughAnchor,
} from "@quackui/report";
import {
  type DataBlock,
  DEFAULT_DRILL_THROUGH_LIMIT,
  MAX_BLOCK_LIMIT,
  MAX_DRILL_THROUGH_COLUMNS,
  type ModelDefinition,
  refKey,
} from "@quackui/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { api } from "@/lib/api";
import { FieldPicker } from "../DropZone";
import { REPORTS_KEY } from "../hooks";

type Mode = "off" | "rows" | "report";

/** Fields a Show rows column can be: dimensions, and measures with a value on each row. */
export const rowColumnOk = (id: string, fields: FieldIndex) => {
  const info = fields.get(id);
  if (!info) return false;
  if (info.role === "dimension") return true;
  return (
    !info.calculation &&
    !info.dimension &&
    !id.includes("~") &&
    fields.measureMap().get(info.base.id)?.column != null
  );
};

export function DrillThroughProperties({
  block,
  reportId,
  modelId,
  model,
  fields,
  label,
  set,
}: {
  block: DataBlock;
  /** The report being edited, which can't be its own target; absent while it's unsaved. */
  reportId?: string;
  modelId: string;
  model: ModelDefinition;
  fields: FieldIndex;
  label: (id: string) => string;
  set: (b: DataBlock) => void;
}) {
  const id = useId();
  const dt = block.drillThrough;
  const mode: Mode = !dt ? "off" : "columns" in dt ? "rows" : "report";
  const reports = useQuery({
    queryKey: REPORTS_KEY,
    queryFn: api.listReports,
  });
  const [limitText, setLimitText] = useState<string | null>(null);
  const targets = (reports.data ?? []).filter((r) => r.model.id === modelId && r.id !== reportId);
  const anchor = throughAnchor(block, null, fields);
  const anchorTable = (() => {
    const m = anchor ? fields.measureMap().get(anchor) : undefined;
    if (!m) return null;
    return model.tables.find((t) => refKey(t.ref) === refKey(m.table))?.label ?? m.table.table;
  })();

  const choose = (next: Mode) => {
    if (next === mode) return;
    if (next === "off") set(setDrillThrough(block, undefined));
    else if (next === "rows") {
      // A block with nothing listable (a KPI of a row count) starts with its table's first field.
      const m = anchor ? fields.measureMap().get(anchor) : undefined;
      const reach = m ? reachableTables(model, m.table) : null;
      const columns = defaultThroughColumns(block, fields);
      const first = model.dimensions.find((d) => reach?.has(refKey(d.table)))?.id;
      const start = columns.length ? columns : first ? [first] : [];
      if (start.length) set(setDrillThrough(block, { columns: start }));
    } else {
      const first = targets[0];
      if (first) set(setDrillThrough(block, { report: first.id }));
    }
  };

  const columns = dt && "columns" in dt ? dt.columns : [];
  const setColumns = (next: string[]) =>
    dt && "columns" in dt && set(setDrillThrough(block, { ...dt, columns: next }));
  const move = (i: number, by: number) => {
    const next = [...columns];
    const [c] = next.splice(i, 1);
    if (c === undefined) return;
    next.splice(i + by, 0, c);
    setColumns(next);
  };
  const commitLimit = () => {
    if (limitText === null || !dt || !("columns" in dt)) return;
    const n = Number.parseInt(limitText.trim(), 10);
    const { limit: _, ...rest } = dt;
    set(
      setDrillThrough(
        block,
        Number.isFinite(n) && n >= 1 ? { ...rest, limit: Math.min(n, MAX_BLOCK_LIMIT) } : rest,
      ),
    );
    setLimitText(null);
  };
  const target = dt && "report" in dt ? dt.report : "";

  return (
    <div className="space-y-2" data-drill-through-properties="">
      <label htmlFor={`${id}-mode`} className="block text-xs text-stone-500">
        When a value is clicked
      </label>
      <Select
        id={`${id}-mode`}
        value={mode}
        onChange={(e) => choose(e.target.value as Mode)}
        className="h-7 text-xs"
      >
        <option value="off">Nothing</option>
        <option value="rows" disabled={mode !== "rows" && !anchor}>
          Show rows
        </option>
        <option value="report" disabled={mode !== "report" && !targets.length}>
          Open report
          {mode !== "report" && reports.isSuccess && !targets.length
            ? " (no other reports on this model)"
            : ""}
        </option>
      </Select>
      {mode !== "off" && (
        <p className="text-xs text-fg-3">
          {anchorTable
            ? `Clicking a value lists the rows of the table behind its measure (${anchorTable} for ${label(anchor as string)}), filtered to what the value stands for.`
            : "Add a measure: drill-through lists the rows behind a measure’s values."}
        </p>
      )}
      {mode === "rows" && (
        <>
          <ul aria-label="Row columns" className="space-y-1">
            {columns.map((c, i) => (
              <li key={c} className="flex items-center gap-1 text-xs">
                <span className="min-w-0 flex-1 truncate">{label(c)}</span>
                <button
                  type="button"
                  aria-label={`Move ${label(c)} up`}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                  className="p-0.5 text-fg-3 hover:bg-hover disabled:opacity-30"
                >
                  <ArrowUp className="size-3" />
                </button>
                <button
                  type="button"
                  aria-label={`Move ${label(c)} down`}
                  disabled={i === columns.length - 1}
                  onClick={() => move(i, 1)}
                  className="p-0.5 text-fg-3 hover:bg-hover disabled:opacity-30"
                >
                  <ArrowDown className="size-3" />
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${label(c)}`}
                  disabled={columns.length === 1}
                  onClick={() => setColumns(columns.filter((x) => x !== c))}
                  className="p-0.5 text-fg-3 hover:bg-hover disabled:opacity-30"
                >
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
          {columns.length < MAX_DRILL_THROUGH_COLUMNS && (
            <FieldPicker
              model={model}
              accept="any"
              label="Add a row column"
              available={(ref) =>
                ref.kind !== "hierarchy" && rowColumnOk(ref.id, fields) && !columns.includes(ref.id)
              }
              onPick={(ref) => {
                if (ref.kind !== "hierarchy" && rowColumnOk(ref.id, fields))
                  setColumns([...columns, ref.id]);
              }}
            />
          )}
          <label htmlFor={`${id}-limit`} className="block text-xs text-stone-500">
            Max rows
          </label>
          <Input
            id={`${id}-limit`}
            inputMode="numeric"
            value={limitText ?? String(dt && "columns" in dt ? (dt.limit ?? "") : "")}
            placeholder={String(DEFAULT_DRILL_THROUGH_LIMIT)}
            onChange={(e) => setLimitText(e.target.value)}
            onBlur={commitLimit}
            onKeyDown={(e) => e.key === "Enter" && commitLimit()}
            className="h-7 text-xs"
          />
        </>
      )}
      {mode === "report" && (
        <>
          <label htmlFor={`${id}-report`} className="block text-xs text-stone-500">
            Report
          </label>
          <Select
            id={`${id}-report`}
            value={target}
            onChange={(e) => set(setDrillThrough(block, { report: e.target.value }))}
            className="h-7 text-xs"
          >
            {!targets.some((r) => r.id === target) && (
              <option value={target}>
                {reports.isPending ? "Loading reports…" : "Choose a report…"}
              </option>
            )}
            {targets.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({r.folder.name})
              </option>
            ))}
          </Select>
          <p className="text-xs text-fg-3">
            It opens filtered to the clicked value’s context. Only reports on this model are listed;
            fields it doesn’t have are skipped.
          </p>
        </>
      )}
    </div>
  );
}
