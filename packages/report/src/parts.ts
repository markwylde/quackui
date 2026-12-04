/** The selectable parts of a block: table columns, chart roles, crosstab fields. */
import {
  CHART_TEMPLATES,
  type ChartRoleId,
  type DataBlock,
  isLegacyChartType,
} from "@quackui/shared";
import { chartRoleSlots, moveChartSlot, removeChartSlot } from "./chart-edit.ts";
import { moveInZone, removeFromZone, zoneIds } from "./edit.ts";
import type { Zone } from "./fields.ts";

export type Part =
  | { kind: "column"; field: string }
  | { kind: "axis" }
  | { kind: "legend" }
  | { kind: "value"; field: string }
  | { kind: "row"; field: string }
  | { kind: "crossColumn"; field: string }
  /** A KPI's one measure. */
  | { kind: "kpiValue" }
  | { kind: "chartRole"; role: ChartRoleId; slot?: string };

export type PartKind = Part["kind"];

/** The zone a part's field lives in. */
export function partZone(part: Exclude<Part, { kind: "chartRole" }>): Zone {
  switch (part.kind) {
    case "column":
      return "columns";
    case "axis":
      return "category";
    case "legend":
      return "series";
    case "value":
      return "measures";
    case "row":
      return "rows";
    case "crossColumn":
      return "crossColumns";
    case "kpiValue":
      return "value";
  }
}

/** The field a part shows, or null when its role is empty. */
export function partField(block: DataBlock, part: Part): string | null {
  if (part.kind === "chartRole")
    return block.type === "chart"
      ? (chartRoleSlots(block, part.role).find((slot) => slot.id === part.slot)?.field ?? null)
      : null;
  if ("field" in part)
    return zoneIds(block, partZone(part)).includes(part.field) ? part.field : null;
  return zoneIds(block, partZone(part))[0] ?? null;
}

/** The part of a block that shows a field in a zone. */
export function partFor(zone: Zone, field: string): Part {
  switch (zone) {
    case "columns":
      return { kind: "column", field };
    case "category":
      return { kind: "axis" };
    case "series":
      return { kind: "legend" };
    case "measures":
      return { kind: "value", field };
    case "rows":
      return { kind: "row", field };
    case "crossColumns":
      return { kind: "crossColumn", field };
    case "value":
      return { kind: "kpiValue" };
  }
}

/** A block's filled parts in display order. */
export function blockParts(block: DataBlock): Part[] {
  switch (block.type) {
    case "table":
      return block.columns.map((c) => ({ kind: "column", field: c.field }));
    case "chart":
      if (!isLegacyChartType(block.chart))
        return CHART_TEMPLATES[block.chart].roles.flatMap<Part>((role) => {
          const slots = chartRoleSlots(block, role.id);
          return slots.length
            ? slots.map((slot) => ({ kind: "chartRole", role: role.id, slot: slot.id }))
            : [{ kind: "chartRole", role: role.id }];
        });
      return [
        ...(block.category ? [{ kind: "axis" } as const] : []),
        ...(block.series ? [{ kind: "legend" } as const] : []),
        ...block.measures.map((field) => ({ kind: "value" as const, field })),
      ];
    case "crosstab":
      return [
        ...block.rows.map((field) => ({ kind: "row" as const, field })),
        ...block.columns.map((field) => ({ kind: "crossColumn" as const, field })),
        ...block.measures.map((field) => ({ kind: "value" as const, field })),
      ];
    case "kpi":
      return block.measure ? [{ kind: "kpiValue" }] : [];
  }
}

export function samePart(a: Part | undefined, b: Part | undefined): boolean {
  if (!a || !b) return a === b;
  return partKey(a) === partKey(b);
}

/** A stable string key for a part, for React keys and DOM attributes. */
export function partKey(part: Part): string {
  if (part.kind === "chartRole") return `chartRole:${part.role}:${part.slot ?? ""}`;
  return "field" in part ? `${part.kind}:${part.field}` : part.kind;
}

/** Whether a part's field can be moved one place within its zone. */
export function canReorder(part: Part): boolean {
  return (
    part.kind === "column" ||
    part.kind === "row" ||
    part.kind === "crossColumn" ||
    part.kind === "value" ||
    (part.kind === "chartRole" && !!part.slot)
  );
}

export function movePartField(block: DataBlock, part: Part, delta: -1 | 1): DataBlock {
  if (part.kind === "chartRole")
    return block.type === "chart" && part.slot
      ? moveChartSlot(block, part.role, part.slot, delta)
      : block;
  const field = partField(block, part);
  return field ? moveInZone(block, partZone(part), field, delta) : block;
}

export function removePartField(block: DataBlock, part: Part, isMeasure: boolean): DataBlock {
  if (part.kind === "chartRole")
    return block.type === "chart" && part.slot
      ? removeChartSlot(block, part.role, part.slot, isMeasure)
      : block;
  const field = partField(block, part);
  return field ? removeFromZone(block, partZone(part), field, isMeasure) : block;
}
