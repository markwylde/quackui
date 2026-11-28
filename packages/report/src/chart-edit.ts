import {
  CHART_TEMPLATES,
  type ChartBlock,
  type ChartRole,
  type ChartRoleId,
  type ChartRoleSlot,
  isLegacyChartType,
  MAX_BLOCK_FIELDS,
} from "@quackui/shared";
import { acceptsChartField } from "./chart-roles.ts";
import type { ResolvedField } from "./edit.ts";
import type { FieldInfo } from "./fields.ts";

export function chartRoleSlots(block: ChartBlock, role: ChartRoleId): readonly ChartRoleSlot[] {
  return block.bindings?.[role] ?? [];
}

function matchingField(
  role: ChartRole,
  field: ResolvedField,
  fields: Map<string, FieldInfo>,
): FieldInfo | undefined {
  const raw = fields.get(field.id);
  if (raw && acceptsChartField(role, raw)) return raw;
  if (role.accepts !== "numericMeasure" && role.accepts !== "additiveMeasure") return;
  const aggregate = field.asMeasure ? fields.get(field.asMeasure) : undefined;
  if (aggregate && acceptsChartField(role, aggregate)) return aggregate;
}

function setSlots(block: ChartBlock, role: ChartRoleId, slots: ChartRoleSlot[]): ChartBlock {
  const bindings = { ...block.bindings, [role]: slots };
  const fields = new Set(
    Object.values(bindings).flatMap((slots) => slots.map((slot) => slot.field)),
  );
  return { ...block, bindings, sort: block.sort.filter((sort) => fields.has(sort.field)) };
}

export type ChartRoleDrop =
  | { ok: true; block: ChartBlock; slot: ChartRoleSlot; replaced?: ChartRoleSlot }
  | { ok: false; message: string };

export function dropChartRole(
  block: ChartBlock,
  roleId: ChartRoleId,
  field: ResolvedField,
  fields: Map<string, FieldInfo>,
  replaceSlotId?: string,
): ChartRoleDrop {
  const template = CHART_TEMPLATES[block.chart];
  const role =
    !isLegacyChartType(block.chart) &&
    template.roles.find((definition) => definition.id === roleId);
  if (!role) return { ok: false, message: `${template.label} does not have that role` };
  const compatible = matchingField(role, field, fields);
  if (!compatible)
    return {
      ok: false,
      message: `${fields.get(field.id)?.label ?? field.id} cannot be used for ${role.label}`,
    };

  if (roleId === "split" && chartRoleSlots(block, "values").length > 1)
    return {
      ok: false,
      message: "A split category chart shows one value; remove the others first",
    };
  const current = chartRoleSlots(block, roleId);
  if (roleId === "values" && current.length && chartRoleSlots(block, "split").length)
    return { ok: false, message: "A split category chart shows one value" };
  const replace = replaceSlotId
    ? current.find((slot) => slot.id === replaceSlotId)
    : role.max === 1
      ? current[0]
      : undefined;
  if (current.some((slot) => slot.field === compatible.id)) {
    return { ok: false, message: `${compatible.label} is already in ${role.label}` };
  }
  if (!replace && current.length >= role.max) {
    return { ok: false, message: `${role.label} accepts up to ${role.max} fields` };
  }
  const existing = Object.values(block.bindings ?? {}).flat();
  if (!replace && existing.length >= MAX_BLOCK_FIELDS) {
    return { ok: false, message: `A block shows at most ${MAX_BLOCK_FIELDS} fields` };
  }
  let next = 1;
  const used = new Set(existing.map((slot) => slot.id));
  while (used.has(`${roleId}-${next}`)) next++;
  const slot = { id: replace?.id ?? `${roleId}-${next}`, field: compatible.id };
  const slots = replace
    ? current.map((prior) => (prior === replace ? slot : prior))
    : [...current, slot];
  const out = setSlots(block, roleId, slots);
  if (
    replace &&
    fields.get(replace.field)?.role === "measure" &&
    !Object.values(out.bindings ?? {})
      .flat()
      .some((slot) => slot.field === replace.field)
  ) {
    out.filters = out.filters.filter((filter) => filter.field !== replace.field);
  }
  return {
    ok: true,
    block: roleId === "split" ? { ...out, limit: undefined } : out,
    slot,
    replaced: replace,
  };
}

export function removeChartSlot(
  block: ChartBlock,
  role: ChartRoleId,
  id: string,
  isMeasure: boolean,
): ChartBlock {
  const slots = chartRoleSlots(block, role);
  const removed = slots.find((slot) => slot.id === id);
  if (!removed) return block;
  const next = setSlots(
    block,
    role,
    slots.filter((slot) => slot.id !== id),
  );
  if (
    isMeasure &&
    !Object.values(next.bindings ?? {})
      .flat()
      .some((slot) => slot.field === removed.field)
  ) {
    next.filters = next.filters.filter((filter) => filter.field !== removed.field);
  }
  return next;
}

export function moveChartSlot(
  block: ChartBlock,
  role: ChartRoleId,
  id: string,
  delta: -1 | 1,
): ChartBlock {
  const slots = [...chartRoleSlots(block, role)];
  const from = slots.findIndex((slot) => slot.id === id);
  const to = from + delta;
  const slot = slots[from];
  if (!slot || to < 0 || to >= slots.length) return block;
  slots.splice(from, 1);
  slots.splice(to, 0, slot);
  return setSlots(block, role, slots);
}

export function replaceChartSlotField(
  block: ChartBlock,
  role: ChartRoleId,
  slotId: string,
  field: string,
  moveFilters: boolean,
): ChartBlock {
  const slots = chartRoleSlots(block, role);
  const slot = slots.find((entry) => entry.id === slotId);
  if (!slot || slot.field === field || slots.some((other) => other.field === field)) return block;
  const bindings = {
    ...block.bindings,
    [role]: slots.map((entry) => (entry.id === slotId ? { ...entry, field } : entry)),
  };
  const stillBound = Object.values(bindings)
    .flat()
    .some((entry) => entry.field === slot.field);
  return {
    ...block,
    bindings,
    sort: stillBound
      ? block.sort
      : block.sort.map((sort) => (sort.field === slot.field ? { ...sort, field } : sort)),
    filters:
      !moveFilters || stillBound
        ? block.filters
        : block.filters.map((filter) =>
            filter.field === slot.field ? { ...filter, field } : filter,
          ),
  };
}
