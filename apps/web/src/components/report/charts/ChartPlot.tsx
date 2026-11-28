import {
  Component,
  type ComponentProps,
  lazy,
  type ReactNode,
  Suspense,
  useMemo,
  useSyncExternalStore,
} from "react";

import { PRINT_PENDING, usePrinting } from "@/components/print/context";
import { chartRuntimeOptions, type TooltipItem } from "./chartRuntime";

const motionQuery = "(prefers-reduced-motion: reduce)";
const motion = () => window.matchMedia?.(motionQuery).matches ?? false;
function watchMotion(listener: () => void) {
  const query = window.matchMedia?.(motionQuery);
  query?.addEventListener?.("change", listener);
  return () => query?.removeEventListener?.("change", listener);
}

const EChartsPlot = lazy(() => import("./EChartsPlot"));

class PlotBoundary extends Component<
  { children: ReactNode; resetKey: unknown },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(previous: { resetKey: unknown }) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? <ChartRenderError /> : this.props.children;
  }
}

export function ChartRenderError({ detail }: { detail?: string } = {}) {
  return (
    <p role="alert" className="px-3 py-4 text-sm text-red-700">
      {detail ? `${detail}. ` : ""}Chart could not be drawn. Chart data is available below.
    </p>
  );
}

export function ChartPlot({
  resetKey,
  option,
  tooltip,
  resolveAt,
  editing = false,
  compactValueAxis = false,
  ...props
}: ComponentProps<typeof EChartsPlot> & {
  resetKey: unknown;
  tooltip: (item: TooltipItem, template?: string) => string;
  editing?: boolean;
  compactValueAxis?: boolean;
}) {
  // On paper nothing moves: animation is off, as with reduced motion.
  const printing = usePrinting();
  const reduce = useSyncExternalStore(watchMotion, motion, () => false) || printing;
  const safe = useMemo(
    () => chartRuntimeOptions(option, tooltip, reduce, editing, compactValueAxis),
    [option, tooltip, reduce, editing, compactValueAxis],
  );
  const resolveSafe = useMemo<typeof resolveAt>(
    () =>
      resolveAt
        ? (selection) => {
            const result = resolveAt(selection);
            return result.ok
              ? {
                  ...result,
                  options: chartRuntimeOptions(
                    result.options,
                    tooltip,
                    reduce,
                    editing,
                    compactValueAxis,
                  ),
                }
              : result;
          }
        : undefined,
    [resolveAt, tooltip, reduce, editing, compactValueAxis],
  );
  return (
    <PlotBoundary resetKey={resetKey}>
      <Suspense
        fallback={
          <p {...PRINT_PENDING} className="px-3 py-4 text-sm text-stone-500">
            Loading chart…
          </p>
        }
      >
        <EChartsPlot
          {...props}
          option={safe}
          resolveAt={resolveSafe}
          keyboardInteractions={!editing && !printing}
        />
      </Suspense>
    </PlotBoundary>
  );
}
