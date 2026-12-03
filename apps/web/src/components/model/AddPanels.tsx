import { humanize } from "@quackui/catalog/infer";
import type { SourceCatalogs } from "@quackui/catalog/validate";
import {
  AGGREGATIONS,
  defaultAlias,
  type Measure,
  type ModelDefinition,
  type ModelSourceBinding,
  type ModelTable,
  refKey,
  type Source,
  TABLE_ROLES,
  uniqueAlias,
} from "@quackui/shared";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { sourceGroups } from "@/lib/source-tree";
import { byYou, catalogColumns, newDimension, newMeasure, removeAlias } from "./edit";

const small = "h-8 w-auto min-w-40";

/** Attached sources: add another ready source, or detach one (its tables go with it). */
export function SourcesPanel({
  bindings,
  available,
  definition,
  locked,
  onChange,
}: {
  bindings: ModelSourceBinding[];
  available: Source[];
  definition: ModelDefinition;
  /** Aliases that can't be renamed (kept from the previous version). */
  locked: Set<string>;
  onChange: (bindings: ModelSourceBinding[], definition: ModelDefinition) => void;
}) {
  const unbound = available.filter(
    (s) => s.status === "ready" && !bindings.some((b) => b.sourceId === s.id),
  );
  const groups = sourceGroups(unbound);
  const options = groups.map((g) => (
    <optgroup key={g.label} label={g.label}>
      {g.sources.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </optgroup>
  ));
  const [pick, setPick] = useState("");
  const nameOf = (id: string) => available.find((s) => s.id === id)?.name ?? id;
  return (
    <div className="space-y-2 sm:col-span-2">
      <p className="text-sm font-medium">Sources</p>
      <ul className="space-y-1" aria-label="Model sources">
        {bindings.map((b) => (
          <li key={b.alias} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-mono text-xs">{b.alias}</span>
            <span className="text-stone-500">{nameOf(b.sourceId)}</span>
            {locked.has(b.alias) && (
              <span className="text-xs text-stone-400">(alias kept from earlier versions)</span>
            )}
            {bindings.length > 1 && (
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Detach ${b.alias}`}
                onClick={() =>
                  onChange(
                    bindings.filter((x) => x.sourceId !== b.sourceId),
                    removeAlias(definition, b.alias),
                  )
                }
              >
                <Trash2 />
              </Button>
            )}
            {unbound.length > 0 && (
              <Select
                aria-label={`Replace source ${b.alias}`}
                className="h-7 w-auto max-w-full text-xs"
                value=""
                onChange={(e) => {
                  const sourceId = e.target.value;
                  if (sourceId)
                    onChange(
                      bindings.map((binding) =>
                        binding.alias === b.alias ? { ...binding, sourceId } : binding,
                      ),
                      removeAlias(definition, b.alias),
                    );
                }}
              >
                <option value="">Replace source…</option>
                {options}
              </Select>
            )}
          </li>
        ))}
      </ul>
      {unbound.length > 0 && (
        <div className="flex items-center gap-2">
          <Select
            aria-label="Source to attach"
            className={small}
            value={pick}
            onChange={(e) => setPick(e.target.value)}
          >
            <option value="">Attach another source…</option>
            {options}
          </Select>
          <Button
            size="sm"
            variant="outline"
            disabled={!pick}
            onClick={() => {
              const s = available.find((x) => x.id === pick);
              if (!s) return;
              const alias = uniqueAlias(
                defaultAlias(s.name),
                new Set(bindings.map((b) => b.alias)),
              );
              onChange([...bindings, { alias, sourceId: s.id }], definition);
              setPick("");
            }}
          >
            <Plus /> Attach
          </Button>
        </div>
      )}
    </div>
  );
}

function tableSelect(def: ModelDefinition, value: string, set: (v: string) => void, name: string) {
  return (
    <Select aria-label={name} className={small} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{name}…</option>
      {usable(def).map((t) => (
        <option key={t.id} value={t.id}>
          {t.label}
        </option>
      ))}
    </Select>
  );
}

function columnSelect(
  columns: { name: string }[],
  table: string,
  value: string,
  set: (v: string) => void,
  name: string,
) {
  return (
    <Select
      aria-label={name}
      className={small}
      value={value}
      onChange={(e) => set(e.target.value)}
      disabled={!table}
    >
      <option value="">{name}…</option>
      {columns.map((col) => (
        <option key={col.name} value={col.name}>
          {col.name}
        </option>
      ))}
    </Select>
  );
}

function usable(def: ModelDefinition): ModelTable[] {
  return def.tables.filter((t) => t.role !== "ignored");
}

/** The "add" form under each editor tab. */
export function AddPanel({
  tab,
  def,
  catalogs,
  bindings,
  onChange,
}: {
  tab: "tables" | "dimensions" | "measures" | "joins" | "hierarchies";
  def: ModelDefinition;
  catalogs: SourceCatalogs | null;
  bindings: ModelSourceBinding[];
  onChange: (def: ModelDefinition) => void;
}) {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [c, setC] = useState("");
  const [d, setD] = useState("");
  const [agg, setAgg] = useState<Measure["aggregation"]>("sum");
  const [levels, setLevels] = useState<string[]>([]);
  const [label, setLabel] = useState("");
  const reset = () => {
    setA("");
    setB("");
    setC("");
    setD("");
    setLevels([]);
    setLabel("");
  };
  const tableById = (id: string) => def.tables.find((t) => t.id === id);
  const columnsOf = (id: string) => {
    const t = tableById(id);
    return t ? catalogColumns(catalogs, t.ref) : [];
  };
  const pickTable = (p: { value: string; set: (v: string) => void; name: string }) =>
    tableSelect(def, p.value, p.set, p.name);
  const pickColumn = (p: {
    table: string;
    value: string;
    set: (v: string) => void;
    name: string;
  }) => columnSelect(columnsOf(p.table), p.table, p.value, p.set, p.name);

  let body: React.ReactNode = null;
  if (tab === "tables") {
    const present = new Set(def.tables.map((t) => refKey(t.ref)));
    const candidates = bindings.flatMap((bd) =>
      (catalogs?.[bd.alias]?.catalog.tables ?? [])
        .map((t) => ({ alias: bd.alias, schema: t.schema, table: t.name }))
        .filter((r) => !present.has(refKey(r))),
    );
    body = (
      <>
        <Select
          aria-label="Table to add"
          className={small}
          value={a}
          onChange={(e) => setA(e.target.value)}
        >
          <option value="">Add a table…</option>
          {candidates.map((r) => (
            <option key={refKey(r)} value={refKey(r)}>
              {r.alias}.{r.table}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Role of new table"
          className={small}
          value={b || "dimension"}
          onChange={(e) => setB(e.target.value)}
        >
          {TABLE_ROLES.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </Select>
        <Button
          size="sm"
          variant="outline"
          disabled={!a}
          onClick={() => {
            const ref = candidates.find((r) => refKey(r) === a);
            if (!ref) return;
            const table: ModelTable = {
              id: `t:${refKey(ref)}`,
              ref,
              role: (b || "dimension") as ModelTable["role"],
              label: humanize(ref.table),
              inference: byYou,
            };
            const dims =
              table.role === "ignored"
                ? []
                : catalogColumns(catalogs, ref).map((col) => newDimension(table, col));
            onChange({
              ...def,
              tables: [...def.tables, table],
              dimensions: [...def.dimensions, ...dims],
            });
            reset();
          }}
        >
          <Plus /> Add table
        </Button>
      </>
    );
  } else if (tab === "dimensions") {
    const t = tableById(a);
    const col = columnsOf(a).find((x) => x.name === b);
    const dim = t && col ? newDimension(t, col) : null;
    body = (
      <>
        {pickTable({
          value: a,
          set: (v) => {
            setA(v);
            setB("");
          },
          name: "Dimension table",
        })}
        {pickColumn({ table: a, value: b, set: setB, name: "Dimension column" })}
        <Button
          size="sm"
          variant="outline"
          disabled={!dim || def.dimensions.some((x) => x.id === dim.id)}
          onClick={() => {
            if (!dim) return;
            onChange({ ...def, dimensions: [...def.dimensions, dim] });
            reset();
          }}
        >
          <Plus /> Add dimension
        </Button>
      </>
    );
  } else if (tab === "measures") {
    const t = tableById(a);
    const column = b === "*" ? null : b || undefined;
    const m =
      t && column !== undefined ? newMeasure(t, column, column === null ? "count" : agg) : null;
    body = (
      <>
        {pickTable({
          value: a,
          set: (v) => {
            setA(v);
            setB("");
          },
          name: "Measure table",
        })}
        <Select
          aria-label="Measure column"
          className={small}
          value={b}
          onChange={(e) => setB(e.target.value)}
          disabled={!a}
        >
          <option value="">Measure column…</option>
          <option value="*">(count rows)</option>
          {columnsOf(a).map((x) => (
            <option key={x.name} value={x.name}>
              {x.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Measure aggregation"
          className={small}
          value={b === "*" ? "count" : agg}
          disabled={b === "*"}
          onChange={(e) => setAgg(e.target.value as Measure["aggregation"])}
        >
          {AGGREGATIONS.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </Select>
        <Button
          size="sm"
          variant="outline"
          disabled={!m || def.measures.some((x) => x.id === m.id)}
          onClick={() => {
            if (!m) return;
            onChange({ ...def, measures: [...def.measures, m] });
            reset();
          }}
        >
          <Plus /> Add measure
        </Button>
      </>
    );
  } else if (tab === "joins") {
    const from = tableById(a);
    const to = tableById(c);
    const ok = from && to && b && d;
    body = (
      <>
        {pickTable({
          value: a,
          set: (v) => {
            setA(v);
            setB("");
          },
          name: "Join from table",
        })}
        {pickColumn({ table: a, value: b, set: setB, name: "Join from column" })}
        <span className="text-stone-400">→</span>
        {pickTable({
          value: c,
          set: (v) => {
            setC(v);
            setD("");
          },
          name: "Join to table",
        })}
        {pickColumn({ table: c, value: d, set: setD, name: "Join to column" })}
        <Button
          size="sm"
          variant="outline"
          disabled={!ok}
          onClick={() => {
            if (!from || !to) return;
            const id = `j:${refKey(from.ref)}(${b})>${refKey(to.ref)}`;
            if (def.joins.some((j) => j.id === id)) return;
            onChange({
              ...def,
              joins: [
                ...def.joins,
                {
                  id,
                  from: { table: from.ref, columns: [b] },
                  to: { table: to.ref, columns: [d] },
                  inference: byYou,
                },
              ],
            });
            reset();
          }}
        >
          <Plus /> Add join
        </Button>
      </>
    );
  } else {
    const dims = def.dimensions.filter((x) => !levels.includes(x.id));
    body = (
      <>
        <Input
          aria-label="Hierarchy name"
          placeholder="Hierarchy name"
          className="h-8 w-48"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <span className="text-xs text-stone-500">
          {levels.map((l) => def.dimensions.find((x) => x.id === l)?.label ?? l).join(" › ") ||
            "no levels yet"}
        </span>
        <Select
          aria-label="Next level"
          className={small}
          value=""
          onChange={(e) => e.target.value && setLevels([...levels, e.target.value])}
        >
          <option value="">Add level (coarsest first)…</option>
          {dims.map((x) => (
            <option key={x.id} value={x.id}>
              {x.folder ? `${x.folder} › ` : ""}
              {x.label}
            </option>
          ))}
        </Select>
        <Button
          size="sm"
          variant="outline"
          disabled={levels.length < 2 || !label.trim()}
          onClick={() => {
            const id = `h:custom.${label
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "_")}`;
            if (def.hierarchies.some((h) => h.id === id)) return;
            onChange({
              ...def,
              hierarchies: [
                ...def.hierarchies,
                { id, label: label.trim(), levels, inference: byYou },
              ],
            });
            reset();
          }}
        >
          <Plus /> Add hierarchy
        </Button>
      </>
    );
  }
  return (
    <Card className="mt-3 flex flex-wrap items-center gap-2 p-3" aria-label={`Add to ${tab}`}>
      {body}
    </Card>
  );
}
