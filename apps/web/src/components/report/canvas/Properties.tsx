import {
  type Action,
  BLOCK_ZONES,
  blockFieldFormat,
  blockFields,
  chartRoleFields,
  conditionalOf,
  dropOn,
  type FieldInfo,
  knownKind,
  MAX_CHART_CATEGORIES,
  moveInZone,
  type Part,
  partField,
  removeFromZone,
  removePartField,
  reportFieldIndex,
  resolveField,
  setColumn,
  setConditional,
  setFieldFormat,
  type TurnTarget,
  tableFields,
  turnInto,
  ZONE_LABEL,
  ZONE_ROLE,
  zoneIds,
} from "@quackui/report";
import {
  type Block,
  type BlockLayout,
  CHART_TEMPLATE_IDS,
  CHART_TEMPLATES,
  CHART_TYPES,
  type DataBlock,
  DEFAULT_PAGE_SIZE,
  type Filter,
  isDataBlock,
  isLegacyChartType,
  MAX_BLOCK_LIMIT,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  type ModelDefinition,
  type ReportDefinition,
  type ReportFilter,
  type ReportProblem,
  type Sort,
  type ValueFormat,
} from "@quackui/shared";
import { ArrowDown, ArrowUp, ChevronRight, Trash2, X } from "lucide-react";
import { lazy, Suspense, useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { aggregationChoices, applyAggregation } from "../aggregation";
import { BLOCK_TYPE_LABEL, blockTitle } from "../BlockView";
import { useReportCalculations } from "../calculations-context";
import { ChartAppearance } from "../charts/ChartAppearance";
import { ChartBindings } from "../charts/ChartBindings";
import { FieldPicker } from "../DropZone";
import { FormatControl } from "../FormatControl";
import { FilterZone } from "../filters";
import { timeZones } from "../periods";
import { ConditionalEditor } from "./ConditionalEditor";
import { DrillThroughProperties } from "./DrillThroughProperties";
import { KpiProperties } from "./KpiProperties";
import { partName } from "./Outline";

const ChartAdvanced = lazy(() => import("../charts/ChartAdvanced"));

/** The Turn into choices, in menu order. */
export const TURN_TARGETS: { key: string; label: string; to: TurnTarget }[] = [
  { key: "table", label: "Table", to: { type: "table" } },
  { key: "crosstab", label: "Crosstab", to: { type: "crosstab" } },
  ...CHART_TEMPLATE_IDS.map((chart) => ({
    key: chart,
    label: isLegacyChartType(chart)
      ? `${CHART_TEMPLATES[chart].label} chart`
      : CHART_TEMPLATES[chart].label,
    to: { type: "chart" as const, chart },
  })),
];

export const QUICK_TURN_TARGETS = TURN_TARGETS.slice(0, 2 + CHART_TYPES.length);

/** Rows-per-page choices; a block's own size is added when it isn't one of these. */
const PAGE_SIZES = [10, 25, 50, 100, 250, 500, 1000];

export const turnKey = (b: DataBlock) => (b.type === "chart" ? b.chart : b.type);

/** Turns a block, then says what was left out. */
export function applyTurn(
  block: DataBlock,
  to: TurnTarget,
  fields: Map<string, FieldInfo>,
  dispatch: (a: Action) => void,
  notify: (m: string, tone?: "info" | "error") => void,
  label: (id: string) => string,
) {
  const r = turnInto(block, to, fields, label);
  if (r.block === block) return;
  dispatch({ type: "block", id: block.id, block: r.block });
  const name = TURN_TARGETS.find((t) => t.key === turnKey(r.block))?.label.toLowerCase();
  notify(
    r.dropped.length
      ? `Turned into a ${name}; left out ${r.dropped.join(", ")}`
      : `Turned into a ${name}`,
  );
}

/** Where a copy of a block goes: offset in free-form, just below it on the grid. */
export function duplicateLayout(block: Block, mode: "free" | "grid"): BlockLayout {
  const l = block.layout;
  return mode === "grid" ? { ...l, y: l.y + l.h } : { ...l, x: l.x + 24, y: l.y + 24 };
}

/** Block filters carry no ids; the filter zone needs some. */
const withIds = (fs: Filter[]): ReportFilter[] => fs.map((f, i) => ({ ...f, id: `bf${i}` }));
/** Block filters as stored: no id or prompt, the rest of the filter kept. */
export const withoutIds = (fs: ReportFilter[]): Filter[] =>
  fs.map(({ field, op, values, ignoreCase }) => ({
    field,
    op,
    ...(values ? { values } : {}),
    ...(ignoreCase ? { ignoreCase: true } : {}),
  }));

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2 border-b border-line-soft px-3 py-2.5">
      <h3 className="text-[11px] font-semibold tracking-[0.04em] text-fg-4 uppercase">{title}</h3>
      {children}
    </section>
  );
}

function NumberField({
  label,
  value,
  onCommit,
  step = 1,
}: {
  label: string;
  value: number;
  onCommit: (n: number) => void;
  step?: number;
}) {
  const [text, setText] = useState<string | null>(null);
  const id = useId();
  const commit = () => {
    if (text === null) return;
    const n = Number.parseInt(text, 10);
    if (Number.isFinite(n)) onCommit(n);
    setText(null);
  };
  return (
    <label htmlFor={id} className="flex items-center gap-1 text-xs text-stone-500">
      <span className="w-3">{label}</span>
      <Input
        id={id}
        aria-label={
          label === "X" ? "Left" : label === "Y" ? "Top" : label === "W" ? "Width" : "Height"
        }
        type="number"
        step={step}
        value={text ?? String(value)}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        className="h-7 px-1.5 text-xs"
      />
    </label>
  );
}

/** A block's place and size. */
export function PositionFields({
  block,
  mode,
  dispatch,
}: {
  block: Block;
  mode: "free" | "grid";
  dispatch: (a: Action) => void;
}) {
  const setRect = (patch: Partial<BlockLayout>) =>
    dispatch({ type: "layout", id: block.id, rect: { ...block.layout, ...patch } });
  return (
    <Section title={mode === "grid" ? "Position (grid cells)" : "Position (px)"}>
      <div className="grid grid-cols-2 gap-1.5">
        <NumberField label="X" value={block.layout.x} onCommit={(x) => setRect({ x })} />
        <NumberField label="Y" value={block.layout.y} onCommit={(y) => setRect({ y })} />
        <NumberField label="W" value={block.layout.w} onCommit={(w) => setRect({ w })} />
        <NumberField label="H" value={block.layout.h} onCommit={(h) => setRect({ h })} />
      </div>
    </Section>
  );
}

/** Report-level settings, shown when no block is selected. */
export function ReportProperties({
  def,
  dispatch,
}: {
  def: ReportDefinition;
  dispatch: (a: Action) => void;
}) {
  return (
    <div>
      <Section title="Page layout">
        <fieldset className="space-y-1 text-[13px]">
          <legend className="sr-only">Layout</legend>
          {(
            [
              ["free", "Free-form", "Place blocks anywhere; they may overlap."],
              ["grid", "Grid", "12 columns; reflows on narrow screens."],
            ] as const
          ).map(([mode, name, hint]) => (
            <label key={mode} className="flex items-start gap-2">
              <input
                type="radio"
                name="layout-mode"
                checked={def.layout.mode === mode}
                onChange={() => dispatch({ type: "reportLayout", mode })}
                className="mt-1"
              />
              <span>
                {name}
                <span className="block text-xs text-stone-500">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {def.layout.mode === "free" && (
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={def.layout.snap}
              onChange={(e) => dispatch({ type: "reportLayout", snap: e.target.checked })}
            />
            Snap to grid and guides
          </label>
        )}
      </Section>
      <Section title="Time zone">
        <div className="text-[13px]">
          <Select
            aria-label="Report time zone"
            value={def.timeZone ?? "UTC"}
            onChange={(e) =>
              dispatch({
                type: "timeZone",
                timeZone: e.target.value === "UTC" && !def.timeZone ? undefined : e.target.value,
              })
            }
            className="h-7 text-xs"
          >
            {timeZones(def.timeZone).map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </Select>
        </div>
        <p className="text-xs text-stone-500">
          Decides which date is “today” for period filters, for every viewer and manual run.
          Schedules use their own zone.
        </p>
      </Section>
      <Section title="Blocks">
        <p className="text-xs text-stone-500">
          Drag a field from the left onto the page to start a table, or onto a table to add a
          column. Click a block to select it, then click a column or part to set it up; right-click
          for more.
        </p>
      </Section>
    </div>
  );
}

/** The selected block's settings. */
export function BlockProperties({
  block,
  def,
  model,
  modelId,
  fields,
  label,
  problems,
  dispatch,
  notify,
  onDuplicate,
  onRemove,
  reportId,
}: {
  block: DataBlock;
  def: ReportDefinition;
  model: ModelDefinition;
  modelId: string;
  fields: Map<string, FieldInfo>;
  /** The saved report, which drill-through can't target; absent for a new one. */
  reportId?: string;
  label: (id: string) => string;
  problems: ReportProblem[];
  dispatch: (a: Action) => void;
  notify: (m: string, tone?: "info" | "error") => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const calcs = useReportCalculations();
  const fieldIndex = useMemo(() => reportFieldIndex(model, def), [model, def]);
  const set = (b: DataBlock) => dispatch({ type: "block", id: block.id, block: b });
  const mode = def.layout.mode;
  const shown = [...new Set(blockFields(block))];
  const specialized = block.type === "chart" && !isLegacyChartType(block.chart);
  const freeSort = shown.filter((f) => !block.sort.some((s) => s.field === f));
  const setSort = (sort: Sort[]) => set({ ...block, sort });
  // A category chart's limit is Max categories (past it: "Other"); other charts have none.
  const categoryChart = block.type === "chart" && CHART_TEMPLATES[block.chart].maxRows;
  const showLimit = block.type !== "chart" || categoryChart;
  const limitAllowed =
    block.type !== "chart" || (categoryChart && !chartRoleFields(block, "split").length);
  const limitMax = block.type === "chart" ? MAX_CHART_CATEGORIES : MAX_BLOCK_LIMIT;
  const blockMeasures =
    block.type === "table"
      ? tableFields(block).filter((id) => fields.get(id)?.role === "measure")
      : block.type === "chart"
        ? blockFields(block).filter((id) => fields.get(id)?.role === "measure")
        : [];
  const [chartTab, setChartTab] = useState<"Data" | "Appearance" | "Advanced">("Data");
  const [title, setTitle] = useState<string | null>(null);
  const commitTitle = () => {
    if (title === null) return;
    const t = title.trim();
    set({ ...block, title: t || undefined });
    setTitle(null);
  };
  const [limitText, setLimitText] = useState<string | null>(null);
  const commitLimit = () => {
    if (limitText === null || block.type === "kpi") return;
    const trimmed = limitText.trim();
    if (!trimmed) {
      if (block.limit !== undefined) set({ ...block, limit: undefined });
    } else {
      const n = Number.parseInt(trimmed, 10);
      if (Number.isFinite(n) && n >= 1) {
        const clamped = Math.min(n, limitMax);
        if (clamped !== block.limit) set({ ...block, limit: clamped });
      }
    }
    setLimitText(null);
  };

  return (
    <div>
      <Section title={BLOCK_TYPE_LABEL[block.type]}>
        <label htmlFor="block-title" className="block text-xs text-stone-500">
          Title
        </label>
        <Input
          id="block-title"
          value={title ?? block.title ?? ""}
          placeholder={blockTitle({ ...block, title: undefined }, label)}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => e.key === "Enter" && commitTitle()}
          className="h-7 text-xs"
        />
        {block.type !== "kpi" && (
          <>
            <label htmlFor="block-turn" className="block text-xs text-stone-500">
              Turn into
            </label>
            <Select
              id="block-turn"
              value={turnKey(block)}
              onChange={(e) => {
                const t = TURN_TARGETS.find((x) => x.key === e.target.value);
                if (t) applyTurn(block, t.to, fields, dispatch, notify, label);
              }}
              className="h-7 text-xs"
            >
              {TURN_TARGETS.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </Select>
          </>
        )}
      </Section>

      {block.type === "chart" && (
        <nav aria-label="Chart properties" className="flex border-b border-line px-3">
          {(["Data", "Appearance", "Advanced"] as const).map((tab) => (
            <button
              type="button"
              key={tab}
              aria-pressed={tab === chartTab}
              onClick={() => setChartTab(tab)}
              className={cn(
                "flex-1 px-2 py-2 text-xs hover:bg-hover",
                tab === chartTab &&
                  "bg-selected font-semibold shadow-[inset_0_-2px_var(--color-duck-rule)]",
              )}
            >
              {tab}
            </button>
          ))}
        </nav>
      )}
      {block.type === "chart" && chartTab === "Appearance" && (
        <Section title="Chart appearance">
          <ChartAppearance block={block} set={set} />
        </Section>
      )}
      {block.type === "chart" && chartTab === "Advanced" && (
        <Section title="Chart options">
          <Suspense fallback={<p className="text-xs text-fg-3">Loading options…</p>}>
            <ChartAdvanced key={block.id} block={block} set={set} />
          </Suspense>
        </Section>
      )}
      {(block.type !== "chart" || chartTab === "Data") && (
        <>
          <Section title="Fields">
            {specialized && block.type === "chart" ? (
              <ChartBindings
                key={block.id}
                block={block}
                model={model}
                fields={fields}
                label={label}
                set={set}
                notify={notify}
              />
            ) : (
              BLOCK_ZONES[block.type].map((zone) => {
                const ids = zoneIds(block, zone);
                const name = ZONE_LABEL[zone];
                return (
                  <div key={zone} className="space-y-1">
                    <p className="text-xs text-stone-500">{name}</p>
                    <ul aria-label={`${name} fields`} className="space-y-0.5">
                      {ids.map((id, i) => (
                        <li key={id} className="flex items-center gap-0.5 text-[13px]">
                          <span className="min-w-0 flex-1 truncate" title={label(id)}>
                            {label(id)}
                          </span>
                          {(() => {
                            const choices = aggregationChoices(block, id, fields, model);
                            if (choices.length < 2) return null;
                            return (
                              <Select
                                aria-label={`Aggregation of ${label(id)}`}
                                value={choices.find((c) => c.checked)?.key}
                                onChange={(e) => {
                                  const c = choices.find((x) => x.key === e.target.value);
                                  const next = c && applyAggregation(block, id, c);
                                  if (next) set(next);
                                }}
                                className="h-7 w-20 shrink-0 px-1.5 text-xs"
                              >
                                {choices.map((c) => (
                                  <option key={c.key} value={c.key} disabled={!!c.disabled}>
                                    {c.name}
                                  </option>
                                ))}
                              </Select>
                            );
                          })()}
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Move ${label(id)} up`}
                            disabled={i === 0}
                            onClick={() => set(moveInZone(block, zone, id, -1))}
                          >
                            <ArrowUp />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Move ${label(id)} down`}
                            disabled={i === ids.length - 1}
                            onClick={() => set(moveInZone(block, zone, id, 1))}
                          >
                            <ArrowDown />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Remove ${label(id)}`}
                            onClick={() =>
                              set(
                                removeFromZone(block, zone, id, fields.get(id)?.role === "measure"),
                              )
                            }
                          >
                            <X />
                          </Button>
                        </li>
                      ))}
                    </ul>
                    <FieldPicker
                      model={model}
                      accept={ZONE_ROLE[zone]}
                      label={`Add a field to ${name}`}
                      onPick={(ref) => {
                        const f = resolveField(ref, model, calcs);
                        if (!f) return;
                        const r = dropOn(block, { kind: "zone", zone }, f, label);
                        if (r.ok) set(r.block);
                        else notify(r.message, "error");
                      }}
                    />
                  </div>
                );
              })
            )}
          </Section>

          {block.type === "kpi" && (
            <Section title="Target and comparison">
              <KpiProperties
                block={block}
                fields={fields}
                label={label}
                timeZone={def.timeZone}
                set={set}
              />
            </Section>
          )}

          {block.type !== "kpi" && (
            <Section title="Sort and limit">
              {block.sort.length === 0 && <p className="text-xs text-stone-500">Default order</p>}
              <ul className="space-y-1">
                {block.sort.map((s, i) => (
                  <li key={s.field} className="flex items-center gap-1 text-[13px]">
                    <span className="min-w-0 flex-1 truncate">{label(s.field)}</span>
                    <Select
                      aria-label={`Direction for ${label(s.field)}`}
                      value={s.dir}
                      onChange={(e) =>
                        setSort(
                          block.sort.map((x, j) =>
                            j === i ? { ...x, dir: e.target.value as Sort["dir"] } : x,
                          ),
                        )
                      }
                      className="h-7 w-28 shrink-0 text-xs"
                    >
                      <option value="asc">Ascending</option>
                      <option value="desc">Descending</option>
                    </Select>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Stop sorting by ${label(s.field)}`}
                      onClick={() => setSort(block.sort.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </Button>
                  </li>
                ))}
              </ul>
              {freeSort.length > 0 && (
                <Select
                  aria-label="Add sort"
                  value=""
                  onChange={(e) =>
                    e.target.value &&
                    setSort([...block.sort, { field: e.target.value, dir: "desc" }])
                  }
                  className="h-7 text-xs"
                >
                  <option value="">Add a sort…</option>
                  {freeSort.map((f) => (
                    <option key={f} value={f}>
                      {label(f)}
                    </option>
                  ))}
                </Select>
              )}
              {showLimit && (
                <div>
                  <label htmlFor="block-limit" className="mb-1 block text-xs text-stone-500">
                    {block.type === "chart" ? "Max categories" : "Max rows (Top N)"}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <Input
                      id="block-limit"
                      type="number"
                      min={1}
                      max={limitMax}
                      disabled={!limitAllowed}
                      value={
                        limitText ??
                        (block.limit !== undefined ? String(Math.min(block.limit, limitMax)) : "")
                      }
                      placeholder={
                        !limitAllowed ? "Unavailable" : block.type === "chart" ? "100" : "All"
                      }
                      onChange={(e) => setLimitText(e.target.value)}
                      onBlur={commitLimit}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitLimit();
                        else if (e.key === "Escape") setLimitText(null);
                      }}
                      className="h-7 w-28 text-xs"
                    />
                    {limitAllowed && block.limit !== undefined && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setLimitText(null);
                          set({ ...block, limit: undefined });
                        }}
                        title={
                          block.type === "chart"
                            ? "Back to 100 categories, the rest combined into Other"
                            : "Remove row limit (show all rows up to server cap)"
                        }
                        className="h-7 px-2 text-xs text-stone-500"
                      >
                        {block.type === "chart" ? "Default" : "All"}
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {block.type !== "chart" && (
                <div>
                  <label htmlFor="block-page-size" className="mb-1 block text-xs text-stone-500">
                    Rows per page
                  </label>
                  <Select
                    id="block-page-size"
                    value={String(block.pageSize ?? DEFAULT_PAGE_SIZE)}
                    onChange={(e) => {
                      const v = e.target.value;
                      const pageSize = v === "all" ? "all" : Number(v);
                      set({
                        ...block,
                        pageSize: pageSize === DEFAULT_PAGE_SIZE ? undefined : pageSize,
                      });
                    }}
                    className="h-7 w-28 text-xs"
                  >
                    <option value="all">Off</option>
                    {[
                      ...new Set([
                        ...PAGE_SIZES,
                        ...(typeof block.pageSize === "number" ? [block.pageSize] : []),
                      ]),
                    ]
                      .sort((a, b) => a - b)
                      .map((n) => (
                        <option key={n} value={n}>
                          {n.toLocaleString()}
                        </option>
                      ))}
                  </Select>
                </div>
              )}
              {block.type === "crosstab" && (
                <fieldset className="space-y-1 text-[13px]">
                  <legend className="mb-1 text-xs text-stone-500">Totals</legend>
                  {(["rows", "columns", "grand"] as const).map((k) => (
                    <label key={k} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={block.totals[k]}
                        onChange={(e) =>
                          set({ ...block, totals: { ...block.totals, [k]: e.target.checked } })
                        }
                      />
                      {k === "rows"
                        ? "Row totals"
                        : k === "columns"
                          ? "Column totals"
                          : "Grand total"}
                    </label>
                  ))}
                </fieldset>
              )}
              {block.type !== "chart" && (
                <label className="flex items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={block.fixedHeaders !== false}
                    onChange={(e) =>
                      set({ ...block, fixedHeaders: e.target.checked ? undefined : false })
                    }
                  />
                  Fixed headers
                </label>
              )}
            </Section>
          )}

          <Section title="Interactions">
            {block.type !== "kpi" && (
              <label className="flex items-center gap-2 text-[13px]">
                <input
                  type="checkbox"
                  checked={!!block.crossFilter}
                  onChange={(e) =>
                    set({ ...block, crossFilter: e.target.checked ? true : undefined })
                  }
                />
                Clicks filter other blocks
              </label>
            )}
            <label className="flex items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                checked={!block.ignoreCrossFilters}
                onChange={(e) =>
                  set({ ...block, ignoreCrossFilters: e.target.checked ? undefined : true })
                }
              />
              Filtered by other blocks
            </label>
          </Section>

          <Section title="Filters">
            <FilterZone
              fields={fields}
              timeZone={def.timeZone}
              name="Block filters"
              filters={withIds(block.filters)}
              model={model}
              modelId={modelId}
              label={label}
              allowPrompt={false}
              measures={blockMeasures}
              measureRefusal={
                block.type === "crosstab"
                  ? "Crosstabs filter on dimensions only"
                  : "Filter on a measure the block shows"
              }
              onChange={(fs) => set({ ...block, filters: withoutIds(fs) })}
            />
          </Section>

          <Section title="Drill-through">
            <DrillThroughProperties
              block={block}
              reportId={reportId}
              modelId={modelId}
              model={model}
              fields={fieldIndex}
              label={label}
              set={set}
            />
          </Section>

          <PositionFields block={block} mode={mode} dispatch={dispatch} />
        </>
      )}
      {problems.length > 0 && (
        <Section title="Problems">
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-red-700">
            {problems.map((p) => (
              <li key={`${p.code}${p.itemId ?? ""}${p.message}`}>{p.message}</li>
            ))}
          </ul>
        </Section>
      )}

      <div className="flex gap-2 px-3 py-3">
        <Button size="sm" variant="outline" onClick={onDuplicate}>
          Duplicate
        </Button>
        <Button size="sm" variant="ghost" className="text-red-700" onClick={onRemove}>
          <Trash2 /> Remove
        </Button>
      </div>
    </div>
  );
}

/** Where the selection is: Report › block › part. Each step but the last selects that level. */
export function Breadcrumb({
  block,
  part,
  label,
  select,
}: {
  block: Block | null;
  part?: Part;
  label: (id: string) => string;
  select: (id: string | null, part?: Part) => void;
}) {
  const steps: { level: string; name: string; onClick: () => void }[] = [
    { level: "report", name: "Report", onClick: () => select(null) },
  ];
  if (block)
    steps.push({ level: "block", name: blockTitle(block, label), onClick: () => select(block.id) });
  if (block && isDataBlock(block) && part)
    steps.push({ level: "part", name: partName(block, part, label), onClick: () => {} });
  return (
    <nav aria-label="Selection" className="border-b border-line-soft px-3 py-2">
      <ol className="flex min-w-0 flex-wrap items-center gap-0.5 text-xs">
        {steps.map((st, i) => {
          const last = i === steps.length - 1;
          return (
            <li key={st.level} className="flex min-w-0 items-center gap-0.5">
              {i > 0 && <ChevronRight className="size-3 shrink-0 text-fg-4" aria-hidden />}
              {last ? (
                <span aria-current="location" className="truncate font-semibold text-fg">
                  {st.name}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={st.onClick}
                  className="truncate text-fg-3 underline-offset-2 hover:text-fg hover:underline"
                >
                  {st.name}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

const ALIGNS = [
  { key: "auto", name: "Automatic" },
  { key: "left", name: "Left" },
  { key: "center", name: "Centre" },
  { key: "right", name: "Right" },
] as const;

/** A text or number input that applies its value on Enter or when it loses focus. */
function CommitInput({
  id,
  label: text,
  value,
  placeholder,
  onCommit,
  type = "text",
  min,
  max,
}: {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  onCommit: (v: string) => void;
  type?: "text" | "number";
  min?: number;
  max?: number;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    onCommit(draft);
    setDraft(null);
  };
  return (
    <label htmlFor={id} className="block">
      <span className="mb-1 block text-xs text-stone-500">{text}</span>
      <Input
        id={id}
        type={type}
        min={min}
        max={max}
        value={draft ?? value}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setDraft(null);
        }}
        className="h-7 text-xs"
      />
    </label>
  );
}

/** The selected part's settings: a table column's look, and any part's sort and aggregation. */
export function PartProperties({
  block,
  part,
  model,
  fields,
  label,
  dispatch,
  select,
  notify,
}: {
  block: DataBlock;
  part: Part;
  model: ModelDefinition;
  fields: Map<string, FieldInfo>;
  label: (id: string) => string;
  dispatch: (a: Action) => void;
  select: (id: string | null, part?: Part) => void;
  notify: (m: string, tone?: "info" | "error") => void;
}) {
  const uid = useId();
  const field = partField(block, part);
  const set = (b: DataBlock) => {
    if (b !== block) dispatch({ type: "block", id: block.id, block: b });
  };
  if (part.kind === "chartRole" && block.type === "chart") {
    return (
      <Section title={partName(block, part, label)}>
        <ChartBindings
          key={`${block.id}/${part.role}`}
          block={block}
          model={model}
          fields={fields}
          label={label}
          set={set}
          notify={notify}
          onlyRole={part.role}
          replaceSlot={part.slot}
        />
      </Section>
    );
  }
  if (!field) return null;
  const info = fields.get(field);
  const valueKind = knownKind(info);
  const col = block.type === "table" ? block.columns.find((c) => c.field === field) : undefined;
  const sort = block.sort.find((x) => x.field === field);
  const choices = aggregationChoices(block, field, fields, model);
  const kind = info?.kind;
  const numeric = kind === "number" || info?.role === "measure";
  // A Min or Max of a date is a date; any other measure is a number.
  const formatKind = kind === "date" ? "date" : numeric ? "number" : kind;
  const setFormat = (format: ValueFormat | undefined) => set(setFieldFormat(block, field, format));
  const inherited = info?.item.format;

  return (
    <div>
      <Section title={block.type === "table" ? "Column" : partName(block, part, label)}>
        <p className="truncate text-[13px] font-medium" title={label(field)}>
          {label(field)}
        </p>
        {col && (
          <CommitInput
            id={`${uid}-header`}
            label="Header text"
            value={col.label ?? ""}
            placeholder={label(field)}
            onCommit={(v) => set(setColumn(block, field, { label: v }))}
          />
        )}
        {choices.length > 1 && (
          <label htmlFor={`${uid}-agg`} className="block">
            <span className="mb-1 block text-xs text-stone-500">Aggregation</span>
            <Select
              id={`${uid}-agg`}
              aria-label={`Aggregation of ${label(field)}`}
              value={choices.find((c) => c.checked)?.key}
              onChange={(e) => {
                const c = choices.find((x) => x.key === e.target.value);
                const next = c && applyAggregation(block, field, c);
                if (!next || !c?.ref) return;
                set(next);
                // The part now shows the new ref.
                select(block.id, "field" in part ? { ...part, field: c.ref } : part);
              }}
              className="h-7 text-xs"
            >
              {choices.map((c) => (
                <option key={c.key} value={c.key} disabled={!!c.disabled}>
                  {c.name}
                </option>
              ))}
            </Select>
          </label>
        )}
        {block.type !== "kpi" && (
          <label htmlFor={`${uid}-sort`} className="block">
            <span className="mb-1 block text-xs text-stone-500">Sort</span>
            <Select
              id={`${uid}-sort`}
              aria-label={`Sort by ${label(field)}`}
              value={sort?.dir ?? "none"}
              onChange={(e) => {
                const v = e.target.value;
                if (v !== "asc" && v !== "desc") {
                  set({ ...block, sort: block.sort.filter((x) => x.field !== field) });
                  return;
                }
                set({
                  ...block,
                  sort: sort
                    ? block.sort.map((x) => (x.field === field ? { ...x, dir: v } : x))
                    : [...block.sort, { field, dir: v }],
                });
              }}
              className="h-7 text-xs"
            >
              <option value="none">Not sorted</option>
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </Select>
          </label>
        )}
        {block.type !== "table" && (
          <FormatControl
            id={`${uid}-format`}
            value={blockFieldFormat(block, field)}
            onChange={setFormat}
            valueKind={formatKind}
            inherited={inherited}
          />
        )}
      </Section>

      {col && (
        <Section title="Size and look">
          <div className="flex items-end gap-1.5">
            <div className="flex-1">
              <CommitInput
                id={`${uid}-width`}
                label="Width (px)"
                type="number"
                min={MIN_COLUMN_WIDTH}
                max={MAX_COLUMN_WIDTH}
                value={col.width === undefined ? "" : String(col.width)}
                placeholder="Fits content"
                onCommit={(v) => {
                  const n = Number.parseInt(v, 10);
                  set(
                    setColumn(block, field, {
                      width: Number.isFinite(n)
                        ? Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, n))
                        : undefined,
                    }),
                  );
                }}
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={col.width === undefined}
              onClick={() => set(setColumn(block, field, { width: undefined }))}
            >
              Fit
            </Button>
          </div>
          <FormatControl
            id={`${uid}-format`}
            value={col.format}
            onChange={setFormat}
            valueKind={formatKind}
            inherited={inherited}
          />
          <fieldset>
            <legend className="mb-1 text-xs text-stone-500">Alignment</legend>
            <div className="flex overflow-hidden rounded-md border border-line">
              {ALIGNS.map((a) => {
                const on = (col.align ?? "auto") === a.key;
                return (
                  <button
                    key={a.key}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      set(setColumn(block, field, { align: a.key === "auto" ? undefined : a.key }))
                    }
                    className={cn(
                      "h-7 flex-1 border-l border-line text-xs first:border-l-0",
                      on ? "bg-selected font-semibold text-fg" : "text-fg-3 hover:bg-hover",
                    )}
                  >
                    {a.name}
                  </button>
                );
              })}
            </div>
          </fieldset>
        </Section>
      )}

      {info &&
        (col ||
          (block.type === "crosstab" && part.kind === "value") ||
          (block.type === "kpi" && part.kind === "kpiValue")) && (
          <Section title="Conditional formatting">
            {valueKind ? (
              <ConditionalEditor
                key={`${block.id}/${field}`}
                conditional={conditionalOf(block, field)}
                kind={valueKind}
                format={blockFieldFormat(block, field) ?? inherited}
                totals={block.type === "crosstab"}
                scale={block.type !== "kpi"}
                onChange={(next) => set(setConditional(block, field, next))}
              />
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-stone-500">
                  Available once the type of these values is known.
                </p>
                {conditionalOf(block, field) && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => set(setConditional(block, field, undefined))}
                  >
                    Remove formatting
                  </Button>
                )}
              </div>
            )}
          </Section>
        )}

      <div className="flex gap-2 px-3 py-3">
        <Button
          size="sm"
          variant="ghost"
          className="text-red-700"
          onClick={() => {
            set(removePartField(block, part, info?.role === "measure"));
            select(block.id);
            notify(`Removed ${label(field)} from ${blockTitle(block, label)}`);
          }}
        >
          <Trash2 /> Remove {block.type === "table" ? "column" : "field"}
        </Button>
      </div>
    </div>
  );
}
