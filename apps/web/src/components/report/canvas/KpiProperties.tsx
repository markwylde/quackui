/** A KPI's own settings (kpi-tiles): target, comparison and which way is good. */
import type { FieldInfo } from "@quackui/report";
import type { KpiBlock, KpiComparison, KpiTarget } from "@quackui/shared";
import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { PeriodInput } from "../periods";

type Props = {
  block: KpiBlock;
  fields: Map<string, FieldInfo>;
  label: (id: string) => string;
  timeZone?: string;
  set: (block: KpiBlock) => void;
};

/** `block` with `key` set, or removed when `value` is undefined. */
function withKey<K extends "target" | "comparison" | "better">(
  block: KpiBlock,
  key: K,
  value: KpiBlock[K] | undefined,
): KpiBlock {
  const { [key]: _old, ...rest } = block;
  return (value === undefined ? rest : { ...rest, [key]: value }) as KpiBlock;
}

export function KpiProperties({ block, fields, label, timeZone, set }: Props) {
  const uid = useId();
  const all = [...fields.values()];
  const measures = all.filter((f) => f.role === "measure" && f.id !== block.measure);
  const dates = all.filter((f) => f.role === "dimension" && f.kind === "date");
  const target = block.target;
  const cmp = block.comparison;
  const [number, setNumber] = useState<string | null>(null);
  const commitNumber = () => {
    if (number === null) return;
    const n = Number(number.trim());
    if (number.trim() !== "" && Number.isFinite(n))
      set(withKey(block, "target", { kind: "value", value: n }));
    setNumber(null);
  };
  const setTarget = (next: KpiTarget | undefined) => set(withKey(block, "target", next));
  const setCmp = (next: KpiComparison | undefined) => set(withKey(block, "comparison", next));

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <label htmlFor={`${uid}-target`} className="block text-xs text-stone-500">
          Target
        </label>
        <Select
          id={`${uid}-target`}
          value={target?.kind ?? "none"}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "none") setTarget(undefined);
            else if (v === "value") setTarget({ kind: "value", value: 0 });
            else if (measures[0]) setTarget({ kind: "measure", field: measures[0].id });
          }}
          className="h-7 text-xs"
        >
          <option value="none">No target</option>
          <option value="value">A number</option>
          <option value="measure" disabled={!measures.length}>
            A measure
          </option>
        </Select>
        {target?.kind === "value" && (
          <Input
            aria-label="Target value"
            type="number"
            value={number ?? String(target.value)}
            onChange={(e) => setNumber(e.target.value)}
            onBlur={commitNumber}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitNumber();
              else if (e.key === "Escape") setNumber(null);
            }}
            className="h-7 text-xs"
          />
        )}
        {target?.kind === "measure" && (
          <Select
            aria-label="Target measure"
            value={target.field}
            onChange={(e) => setTarget({ kind: "measure", field: e.target.value })}
            className="h-7 text-xs"
          >
            {!fields.has(target.field) && <option value={target.field}>{target.field}</option>}
            {[
              ...(fields.get(target.field) ? [fields.get(target.field) as FieldInfo] : []),
              ...measures,
            ]
              .filter((f, i, list) => list.findIndex((x) => x.id === f.id) === i)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
          </Select>
        )}
      </div>

      <div className="space-y-1">
        <label htmlFor={`${uid}-cmp`} className="block text-xs text-stone-500">
          Compare with
        </label>
        <Select
          id={`${uid}-cmp`}
          value={cmp?.against ?? "none"}
          onChange={(e) => {
            const v = e.target.value;
            if (v !== "period" && v !== "year") return setCmp(undefined);
            const field = cmp?.field ?? dates[0]?.id;
            if (!field) return;
            setCmp({ ...(cmp ?? { period: "this:month" }), field, against: v });
          }}
          className="h-7 text-xs"
        >
          <option value="none">No comparison</option>
          <option value="period" disabled={!cmp && !dates.length}>
            The period before
          </option>
          <option value="year" disabled={!cmp && !dates.length}>
            The same period a year earlier
          </option>
        </Select>
        {cmp && (
          <>
            <Select
              aria-label="Comparison date"
              value={cmp.field}
              onChange={(e) => setCmp({ ...cmp, field: e.target.value })}
              className="h-7 text-xs"
            >
              {!dates.some((d) => d.id === cmp.field) && (
                <option value={cmp.field}>{label(cmp.field)}</option>
              )}
              {dates.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </Select>
            <label className="flex items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                checked={cmp.period !== undefined}
                onChange={(e) => {
                  const { period: _old, ...rest } = cmp;
                  setCmp(e.target.checked ? { ...rest, period: "this:month" } : rest);
                }}
              />
              Own period
            </label>
            {cmp.period !== undefined ? (
              <PeriodInput
                label="Current period"
                value={cmp.period}
                timeZone={timeZone}
                onChange={(token) => token && setCmp({ ...cmp, period: token })}
              />
            ) : (
              <p className="text-xs text-stone-500">
                Follows the report’s period filters on {label(cmp.field)}.
              </p>
            )}
          </>
        )}
      </div>

      <div className="space-y-1">
        <label htmlFor={`${uid}-better`} className="block text-xs text-stone-500">
          Good when the value is
        </label>
        <Select
          id={`${uid}-better`}
          value={block.better ?? "higher"}
          onChange={(e) =>
            set(withKey(block, "better", e.target.value === "lower" ? "lower" : undefined))
          }
          className="h-7 text-xs"
        >
          <option value="higher">Higher</option>
          <option value="lower">Lower</option>
        </Select>
      </div>
    </div>
  );
}
