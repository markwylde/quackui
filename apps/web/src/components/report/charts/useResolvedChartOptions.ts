import type { ChartOptionResolution, ResolveChartOptionsInput } from "@quackui/report";
import { validateChartRenderWork } from "@quackui/report/chart-option-work";
import { useEffect, useMemo, useState } from "react";

export type ChartViewportSelection = NonNullable<ResolveChartOptionsInput["selection"]>;
type LiveChartOptionResolution = ChartOptionResolution & {
  resolveAt?: (selection: ChartViewportSelection) => ChartOptionResolution;
};

type Resolver = (input: ResolveChartOptionsInput) => ChartOptionResolution;

export function useResolvedChartOptions(
  input: ResolveChartOptionsInput | undefined,
): LiveChartOptionResolution | undefined {
  const [resolve, setResolve] = useState<Resolver>();
  const [loadFailed, setLoadFailed] = useState(false);
  const needsInventory = !!input?.overrides && Object.keys(input.overrides).length > 0;

  useEffect(() => {
    if (!needsInventory || resolve) return;
    let active = true;
    setLoadFailed(false);
    void import("@quackui/report/chart-options").then(
      ({ resolveChartOptions }) => {
        if (active) setResolve(() => resolveChartOptions);
      },
      () => {
        if (active) setLoadFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [needsInventory, resolve]);

  return useMemo(() => {
    if (!input) return undefined;
    if (!needsInventory) {
      const issues = validateChartRenderWork(input.defaults, "$", input.axisDomains);
      return issues.length ? { ok: false, issues } : { ok: true, options: input.defaults };
    }
    if (loadFailed) {
      return {
        ok: false,
        issues: [{ path: "$", message: "Unable to load chart option validation" }],
      };
    }
    const result = resolve?.(input);
    if (resolve && result?.ok && (input.overrides?.media || input.overrides?.options)) {
      return {
        ...result,
        resolveAt: (selection: ChartViewportSelection) => resolve({ ...input, selection }),
      };
    }
    return result;
  }, [input, loadFailed, needsInventory, resolve]);
}
