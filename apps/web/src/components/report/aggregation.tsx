import {
  acceptsChartField,
  blockFields,
  blockZones,
  chartRoleSlots,
  type FieldInfo,
  replaceChartSlotField,
  setAggregation,
  ZONE_ROLE,
} from "@quackui/report";
import {
  AGGREGATION_NAME,
  type Aggregation,
  CHART_TEMPLATES,
  type ChartRoleId,
  type DataBlock,
  dimensionAggregations,
  isLegacyChartType,
  type ModelDefinition,
  measureRef,
} from "@quackui/shared";

export type AggregationChoice = {
  /** Stable key, also the select value: the aggregation, or "none" for a plain dimension. */
  key: string;
  /** null is None: the dimension's own values, not aggregated. */
  aggregation: Aggregation | null;
  name: string;
  /** The field id this choice stores, or null when it can't be stored (an id collision). */
  ref: string | null;
  checked: boolean;
  /** Why it can't be chosen, when it can't. */
  disabled?: string;
  /** True when this adds or removes a dimension's aggregation: its filters stay put. */
  dimension?: boolean;
  chartSlot?: { role: ChartRoleId; id: string };
};

/**
 * The aggregations a field in a block can switch to: a measure's, or for a dimension (plain or
 * aggregated) None plus the dimension's. None is offered only where the zone takes dimensions.
 * Empty when there is nothing to choose.
 */
export function aggregationChoices(
  block: DataBlock,
  id: string,
  fields: Map<string, FieldInfo>,
  model: ModelDefinition,
  targetSlot?: { role: ChartRoleId; id: string },
): AggregationChoice[] {
  const f = fields.get(id);
  if (!f) return [];
  const taken = new Set([...model.dimensions, ...model.measures].map((x) => x.id));
  const inBlock = new Set(blockFields(block));
  const why = (checked: boolean, ref: string | null) =>
    checked
      ? undefined
      : ref === null
        ? "Another field already uses this name"
        : inBlock.has(ref)
          ? "Already in this block"
          : undefined;
  const slots =
    block.type === "chart" && !isLegacyChartType(block.chart)
      ? CHART_TEMPLATES[block.chart].roles.flatMap((role) =>
          chartRoleSlots(block, role.id)
            .filter(
              (slot) =>
                slot.field === id &&
                (!targetSlot || (targetSlot.role === role.id && targetSlot.id === slot.id)),
            )
            .map((slot) => ({ role, id: slot.id })),
        )
      : [];
  if (slots.length > 1) return [];
  const active = slots[0];
  const chartSlot = active && { role: active.role.id, id: active.id };
  const refusal = (checked: boolean, ref: string | null) => {
    const issue = why(checked, ref);
    if (issue || !active || checked || ref === null) return issue;
    const field = fields.get(ref);
    return !field || !acceptsChartField(active.role, field)
      ? `This aggregation is unavailable for ${active.role.label}`
      : undefined;
  };
  const dim = f.role === "dimension" ? f.item : f.dimension;
  if (dim) {
    const zone = blockZones(block).find((z) => z.ids.includes(id))?.zone;
    const plainAllowed = active
      ? active.role.accepts === "numericField"
      : zone !== undefined && ZONE_ROLE[zone] !== "measure";
    const measureAllowed = active
      ? ["numericField", "numericMeasure", "additiveMeasure"].includes(active.role.accepts)
      : zone !== undefined && ZONE_ROLE[zone] !== "dimension";
    if (!measureAllowed) return [];
    const current = f.role === "measure" ? f.aggregation : null;
    const none: AggregationChoice[] = plainAllowed
      ? [
          {
            key: "none",
            aggregation: null,
            name: "None (each value)",
            ref: dim.id,
            checked: current === null,
            disabled: refusal(current === null, dim.id),
            chartSlot,
            dimension: true,
          },
        ]
      : [];
    return [
      ...none,
      ...dimensionAggregations(dim).map((a) => {
        const ref = `${dim.id}~${a}`;
        const checked = a === current;
        const clash = taken.has(ref) ? null : ref;
        return {
          key: a,
          aggregation: a,
          name: AGGREGATION_NAME[a],
          ref: clash,
          checked,
          disabled: refusal(checked, clash),
          chartSlot,
          dimension: true,
        };
      }),
    ];
  }
  if (f.role !== "measure") return [];
  return f.aggregations.map((a) => {
    const ref = measureRef(f.base, a, taken);
    const checked = a === f.aggregation;
    return {
      key: a,
      aggregation: a,
      name: AGGREGATION_NAME[a],
      ref,
      checked,
      disabled: refusal(checked, ref),
      chartSlot,
    };
  });
}

/** The block with a measure switched to another aggregation, or null when nothing changes. */
export function applyAggregation(
  block: DataBlock,
  id: string,
  choice: AggregationChoice,
): DataBlock | null {
  if (choice.checked || choice.disabled || !choice.ref) return null;
  const next =
    choice.chartSlot && block.type === "chart"
      ? replaceChartSlotField(
          block,
          choice.chartSlot.role,
          choice.chartSlot.id,
          choice.ref,
          !choice.dimension,
        )
      : setAggregation(block, id, choice.ref, !choice.dimension);
  return next === block ? null : next;
}
