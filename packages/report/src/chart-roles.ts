import {
  CHART_TEMPLATES,
  type ChartBlock,
  type ChartRole,
  type ChartRoleId,
  isLegacyChartType,
  type ReportProblem,
} from "@quackui/shared";
import type { FieldInfo } from "./fields.ts";

export function chartRoleFields(block: ChartBlock, role: ChartRoleId): string[] {
  if (isLegacyChartType(block.chart)) {
    if (role === "category") return block.category ? [block.category] : [];
    if (role === "split") return block.series ? [block.series] : [];
    if (role === "values") return block.measures;
    return [];
  }
  return block.bindings?.[role]?.map((slot) => slot.field) ?? [];
}

const drillRoles = new Set<ChartRoleId>([
  "category",
  "pointId",
  "split",
  "x",
  "y",
  "entity",
  "date",
  "stream",
  "region",
  "path",
  "source",
  "target",
]);

/** Source fields that can provide a typed value to drill from an explicit data row. */
export function chartDrillFields(block: ChartBlock): string[] {
  const roles = CHART_TEMPLATES[block.chart].roles.filter((role) => drillRoles.has(role.id));
  return [...new Set(roles.flatMap((role) => chartRoleFields(block, role.id)))];
}

export function chartCanReplaceDrillField(
  block: ChartBlock,
  from: string,
  to: FieldInfo | undefined,
): boolean {
  if (!to || to.role !== "dimension") return false;
  const affected = CHART_TEMPLATES[block.chart].roles.filter((role) =>
    chartRoleFields(block, role.id).includes(from),
  );
  return affected.length > 0 && affected.every((role) => acceptsChartField(role, to));
}

export function chartNeeds(block: ChartBlock): string[] {
  const template = CHART_TEMPLATES[block.chart];
  const needs = template.roles
    .filter((role) => chartRoleFields(block, role.id).length < role.min)
    .map((role) => role.label);
  if (template.requiresAsset && !block.chartConfig?.asset) needs.push("a map asset");
  return needs;
}

export function acceptsChartField(role: ChartRole, field: FieldInfo): boolean {
  switch (role.accepts) {
    case "dimension":
      return field.role === "dimension";
    case "numericDimension":
      return field.role === "dimension" && field.kind === "number";
    case "dateDimension":
      return field.role === "dimension" && field.kind === "date";
    case "numericField":
      return field.kind === "number";
    case "numericMeasure":
      return field.role === "measure" && field.kind === "number";
    case "additiveMeasure":
      return (
        field.role === "measure" &&
        field.kind === "number" &&
        field.item.additivity.kind === "additive" &&
        (field.aggregation === "sum" || field.aggregation === "count")
      );
  }
}

export function chartRoleProblems(
  block: ChartBlock,
  fields: Map<string, FieldInfo>,
): Omit<ReportProblem, "blockId">[] {
  if (block.unavailableChart)
    return [
      {
        code: "unsupported_chart",
        message: "This chart requires a compatible version of QuackUI.",
      },
    ];
  const problems: Omit<ReportProblem, "blockId">[] = [];
  const legacy = isLegacyChartType(block.chart);
  if (legacy) {
    if (Object.keys(block.bindings ?? {}).length > 0)
      problems.push({
        code: "unexpected_chart_roles",
        message: "Use the original chart binding fields",
      });
    return problems;
  }
  if (block.category !== null || block.series !== null || block.measures.length > 0)
    problems.push({
      code: "unexpected_chart_roles",
      message: "Use the template’s chart role bindings",
    });

  const template = CHART_TEMPLATES[block.chart];
  const slots = new Set<string>();
  for (const [id, binding] of Object.entries(block.bindings ?? {})) {
    const role = template.roles.find((role) => role.id === id);
    if (!role) {
      problems.push({ code: "unsupported_chart_role", message: `Unknown chart role "${id}"` });
      continue;
    }
    if (binding.length > role.max)
      problems.push({
        code: "chart_role_count",
        message: `${role.label} accepts up to ${role.max} fields`,
      });
    for (const { id: slotId, field: ref } of binding) {
      if (slots.has(slotId))
        problems.push({
          code: "duplicate_chart_slot",
          message: `Two chart slots share the id "${slotId}"`,
        });
      slots.add(slotId);
      const field = fields.get(ref);
      if (!field)
        problems.push({
          code: "unknown_field",
          message: `"${ref}" isn't in the model`,
          itemId: ref,
        });
      else if (!acceptsChartField(role, field))
        problems.push({
          code: "wrong_chart_role",
          message: `${field.label} cannot be used for ${role.label}`,
          itemId: ref,
        });
    }
  }
  const split = chartRoleFields(block, "split").length > 0;
  // A limit saved on a chart that no longer offers one is ignored, not refused (charts-cut-off-data).
  if (block.limit !== undefined && ((!template.maxRows && !template.ignoresLimit) || split))
    problems.push({
      code: "unsupported_chart_limit",
      message: "Max rows is unavailable for this chart",
    });
  if (split && chartRoleFields(block, "values").length > 1)
    problems.push({ code: "series_measures", message: "A split category chart shows one measure" });
  return problems;
}
