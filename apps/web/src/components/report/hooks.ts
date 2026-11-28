import { kindOfType } from "@quackui/catalog/validate";
import { type MeasureKinds, reportFieldIndex } from "@quackui/report";
import type { ModelDefinition, ReportDefinition, VersionSource } from "@quackui/shared";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api } from "@/lib/api";

export const REPORTS_KEY = ["reports"] as const;
export const reportKey = (id: string) => ["report", id] as const;

/** A report with its model's current definition. */
export function useReportWithModel(id: string, enabled = true) {
  const report = useQuery({ queryKey: reportKey(id), queryFn: () => api.getReport(id), enabled });
  const modelId = report.data?.model.id;
  const model = useQuery({
    queryKey: ["model", modelId],
    queryFn: () => api.getModel(modelId as string),
    enabled: enabled && !!modelId,
  });
  return { report, model };
}

/** Field and prompt labels for a model. */
export function useLabels(model: ModelDefinition | undefined, def: ReportDefinition | undefined) {
  return useMemo(() => {
    const fields = model ? reportFieldIndex(model, def ?? {}) : new Map();
    const label = (id: string) => fields.get(id)?.label ?? id;
    const promptLabel = (id: string) => {
      const f = def?.filters.find((x) => x.id === id);
      return f?.prompt?.label ?? (f ? label(f.field) : id);
    };
    return { label, promptLabel };
  }, [model, def]);
}

/**
 * The value kind of each measure's column, from the model's source catalogs, so the editor
 * offers Sum and Average only on numbers. Measures whose catalog isn't loaded are left out.
 */
export function useMeasureKinds(
  model: ModelDefinition,
  sources: VersionSource[] | undefined,
): MeasureKinds {
  const details = useQueries({
    queries: (sources ?? []).map((s) => ({
      queryKey: ["source", s.sourceId],
      queryFn: () => api.getSource(s.sourceId),
      staleTime: 60_000,
    })),
  });
  const byAlias = new Map((sources ?? []).map((s, i) => [s.alias, details[i]?.data?.catalog]));
  const kinds: MeasureKinds = {};
  for (const m of model.measures) {
    if (m.column === null) continue;
    const table = byAlias
      .get(m.table.alias)
      ?.tables.find((t) => t.schema === m.table.schema && t.name === m.table.table);
    const col = table?.columns.find((c) => c.name === m.column);
    if (col) kinds[m.id] = kindOfType(col.type);
  }
  // Stable while the kinds themselves are unchanged, so field indexes aren't rebuilt each render.
  const key = JSON.stringify(kinds);
  // biome-ignore lint/correctness/useExhaustiveDependencies: kinds is captured by key
  return useMemo(() => kinds, [key]);
}
