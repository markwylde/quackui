import {
  CHART_TEMPLATE_IDS,
  CHART_TEMPLATES,
  type ChartRole,
  type ChartTemplateId,
} from "@quackui/shared";
import { BarChart3 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const accepted: Record<ChartRole["accepts"], string> = {
  dimension: "Dimension",
  numericDimension: "Numeric dimension",
  dateDimension: "Date dimension",
  numericMeasure: "Numeric measure",
  numericField: "Numeric dimension or measure",
  additiveMeasure: "Additive measure",
};

export function ChartPicker({
  title,
  active,
  select,
  onClose,
}: {
  title: string;
  active?: ChartTemplateId;
  select: (chart: ChartTemplateId) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<ChartTemplateId>(active ?? "column");
  const searchText = search.trim().toLowerCase();
  const matching = CHART_TEMPLATE_IDS.filter((id) =>
    `${CHART_TEMPLATES[id].label} ${CHART_TEMPLATES[id].series}`.toLowerCase().includes(searchText),
  );
  const current = matching.includes(selected) ? selected : matching[0];
  const template = current ? CHART_TEMPLATES[current] : undefined;
  return (
    <Dialog open wide title={title} onOpenChange={(open) => !open && onClose()}>
      <Input
        autoFocus
        aria-label="Search charts"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Search charts"
        className="mb-3"
      />
      <div className="grid min-h-52 min-w-0 grid-cols-[minmax(9rem,1fr)_minmax(0,1.3fr)] gap-3">
        <ul className="max-h-72 overflow-auto border border-line" aria-label="Chart types">
          {matching.map((id) => (
            <li key={id}>
              <button
                type="button"
                aria-pressed={current === id}
                onClick={() => setSelected(id)}
                className={cn(
                  "flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-hover",
                  current === id && "bg-hover shadow-[inset_2px_0_var(--color-duck-rule)]",
                )}
              >
                <BarChart3 aria-hidden className="size-3.5 shrink-0 text-fg-3" />
                {CHART_TEMPLATES[id].label}
              </button>
            </li>
          ))}
          {matching.length === 0 && <li className="p-2 text-xs text-fg-3">No matching charts</li>}
        </ul>
        {template && (
          <div className="max-h-72 space-y-2 overflow-auto px-1 text-xs">
            <h2 className="font-semibold">{template.label}</h2>
            <dl className="space-y-1 text-fg-2">
              {template.roles.map((role) => (
                <div key={role.id} className="border-b border-line-soft pb-1">
                  <dt className="font-medium">{role.label}</dt>
                  <dd>
                    {accepted[role.accepts]} (
                    {role.min === role.max ? role.min : `${role.min}–${role.max}`})
                  </dd>
                </div>
              ))}
            </dl>
            {template.requiresAsset && <p>Requires a map asset.</p>}
            {template.complete && <p>Requires the complete query result.</p>}
            <p>
              {["bar", "line", "barLine", "pie", "pictorialBar", "funnel"].includes(template.series)
                ? "Plots up to 100 categories and 12 series."
                : "Uses up to 2,000 source rows and 2,000 plotted items."}
            </p>
            <p>
              {template.maxRows
                ? "Supports Max rows when no split is bound."
                : "Max rows unavailable."}
            </p>
            <p>
              {["tree", "treemap", "sunburst"].includes(template.series)
                ? "Navigate the hierarchy in the plot. Drill from eligible data rows."
                : "Read the plotted data and drill from eligible values."}
            </p>
          </div>
        )}
      </div>
      <DialogActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" disabled={!current} onClick={() => current && select(current)}>
          {title === "Insert chart" ? "Insert chart" : "Convert chart"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
