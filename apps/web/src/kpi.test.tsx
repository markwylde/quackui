import { afterEach, describe, expect, mock, test } from "bun:test";
import type { FieldInfo } from "@quackui/report";
import {
  type KpiBlock,
  KpiBlockSchema,
  MASK,
  type QueryResult,
  type ResultValue,
} from "@quackui/shared";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BlockResultView } from "./components/report/BlockView";
import { KpiProperties } from "./components/report/canvas/KpiProperties";
import { KpiView } from "./components/report/KpiView";

afterEach(() => cleanup());

const LABELS: Record<string, string> = {
  "m:rev": "Revenue",
  "m:budget": "Budget",
  "d:day": "Order date",
};
const label = (id: string) => LABELS[id] ?? id;

function result(ids: string[], row: ResultValue[] | null, masked: string[] = []): QueryResult {
  return {
    columns: ids.map((id) => ({
      id,
      label: label(id),
      role: "measure",
      kind: "number",
      type: "X",
      ...(masked.includes(id) ? { masked: true } : {}),
    })),
    rows: row ? [row] : [],
    rowCount: row ? 1 : 0,
    truncated: false,
    sql: "",
    params: [],
    durationMs: 1,
    cached: false,
    modelVersion: 1,
    ranAt: "2026-01-01T00:00:00.000Z",
  };
}

const kpi = (extra: object = {}): KpiBlock =>
  KpiBlockSchema.parse({
    id: "k",
    tabId: "tab1",
    layout: { x: 0, y: 0, w: 280, h: 160 },
    type: "kpi",
    measure: "m:rev",
    ...extra,
  });
const cmp = { field: "d:day", period: "this:month", against: "period" } as const;

describe("KPI tile", () => {
  test("value, target, percentage and a good change with a non-colour cue", () => {
    const block = kpi({
      format: { kind: "currency", currency: "GBP", decimals: 0 },
      target: { kind: "value", value: 100 },
      comparison: cmp,
    });
    render(
      <BlockResultView
        block={block}
        title="Revenue"
        label={label}
        results={{ main: result(["m:rev"], [110]), comparison: result(["m:rev"], [100]) }}
      />,
    );
    expect(screen.getByText("Revenue")).toBeTruthy();
    expect(document.querySelector("[data-kpi-value]")?.textContent).toBe("£110");
    expect(document.querySelector("[data-kpi-target]")?.textContent).toBe(
      "Target £100 · 110.0% of target",
    );
    const change = document.querySelector("[data-kpi-change]");
    expect(change?.getAttribute("data-kpi-change")).toBe("positive");
    expect(change?.textContent).toContain("Up, good");
    expect(change?.textContent).toContain("+£10 (+10.0%)");
    expect(change?.textContent).toContain("vs previous period (This month): £100");
  });

  test("lower is better; empty earlier value; zero target", () => {
    const { rerender } = render(
      <KpiView
        block={kpi({ comparison: cmp, better: "lower" })}
        label={label}
        results={{ main: result(["m:rev"], [12]), comparison: result(["m:rev"], [10]) }}
      />,
    );
    expect(document.querySelector("[data-kpi-change]")?.getAttribute("data-kpi-change")).toBe(
      "negative",
    );
    rerender(
      <KpiView
        block={kpi({ comparison: cmp, target: { kind: "value", value: 0 } })}
        label={label}
        results={{ main: result(["m:rev"], [5]), comparison: result(["m:rev"], null) }}
      />,
    );
    expect(document.querySelector("[data-kpi-target]")?.textContent).toContain("— of target");
    expect(document.querySelector("[data-kpi-change]")?.textContent).toContain("— (—)");
    expect(document.querySelector("[data-kpi-change]")?.textContent).toContain(": —");
    expect(document.querySelector("[data-kpi-change]")?.textContent).toContain("Change unknown");
    expect(document.querySelector("[data-kpi-change]")?.getAttribute("data-kpi-change")).toBe(
      "unknown",
    );
  });

  test("a masked measure and a comparison note", () => {
    render(
      <KpiView
        block={kpi({
          comparison: { field: "d:day", against: "year" },
          target: { kind: "value", value: 1 },
        })}
        label={label}
        note="The comparison needs a period on Order date."
        results={{ main: result(["m:rev"], [null], ["m:rev"]) }}
      />,
    );
    expect(document.querySelector("[data-kpi-value]")?.textContent).toBe(MASK);
    expect(document.querySelector("[data-kpi-change]")).toBeNull();
    expect(screen.getByText("The comparison needs a period on Order date.")).toBeTruthy();
  });

  test("a stored run without a comparison part says why instead of an empty change", () => {
    render(
      <KpiView
        block={kpi({ comparison: { field: "d:day", against: "period" } })}
        label={label}
        results={{ main: result(["m:rev"], [5]) }}
      />,
    );
    expect(document.querySelector("[data-kpi-change]")).toBeNull();
    expect(screen.getByText("No comparison: it needs a period on Order date.")).toBeTruthy();
  });

  test("the first matching highlight rule styles the value", () => {
    render(
      <KpiView
        block={kpi({
          conditional: {
            rules: [
              { id: "r", op: "lt", values: [1000], tone: "negative", apply: "fill", bold: true },
            ],
          },
        })}
        label={label}
        results={{ main: result(["m:rev"], [900]) }}
      />,
    );
    const value = document.querySelector("[data-kpi-value]") as HTMLElement;
    expect(value.className).toContain("font-black");
    expect(value.getAttribute("style")).toContain("--cf-negative");
  });
});

describe("KPI properties", () => {
  const fields = new Map<string, FieldInfo>(
    [
      { id: "m:rev", label: "Revenue", role: "measure", kind: "number" },
      { id: "m:budget", label: "Budget", role: "measure", kind: "number" },
      { id: "d:day", label: "Order date", role: "dimension", kind: "date" },
    ].map((f) => [f.id, f as unknown as FieldInfo]),
  );

  test("sets a target, a comparison and the good direction", async () => {
    const set = mock((_b: KpiBlock) => {});
    const user = userEvent.setup();
    const { rerender } = render(
      <KpiProperties block={kpi()} fields={fields} label={label} set={set} />,
    );
    await user.selectOptions(screen.getByLabelText("Target"), "measure");
    expect(set.mock.calls.at(-1)?.[0].target).toEqual({ kind: "measure", field: "m:budget" });
    await user.selectOptions(screen.getByLabelText("Compare with"), "year");
    expect(set.mock.calls.at(-1)?.[0].comparison).toEqual({
      field: "d:day",
      period: "this:month",
      against: "year",
    });
    await user.selectOptions(screen.getByLabelText("Good when the value is"), "lower");
    expect(set.mock.calls.at(-1)?.[0].better).toBe("lower");

    rerender(
      <KpiProperties
        block={kpi({ target: { kind: "value", value: 5 }, comparison: cmp, better: "lower" })}
        fields={fields}
        label={label}
        set={set}
      />,
    );
    const number = screen.getByLabelText("Target value");
    await user.clear(number);
    await user.type(number, "250{Enter}");
    expect(set.mock.calls.at(-1)?.[0].target).toEqual({ kind: "value", value: 250 });
    await user.click(screen.getByLabelText("Own period"));
    expect(set.mock.calls.at(-1)?.[0].comparison).toEqual({ field: "d:day", against: "period" });
    await user.selectOptions(screen.getByLabelText("Good when the value is"), "higher");
    expect(set.mock.calls.at(-1)?.[0]).not.toHaveProperty("better");
    await user.selectOptions(screen.getByLabelText("Compare with"), "none");
    expect(set.mock.calls.at(-1)?.[0]).not.toHaveProperty("comparison");
  });
});
