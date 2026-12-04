import { type ModelDefinition, refKey, type TableRef } from "@quackui/shared";

/** Tables reachable from `root` along the model's many-to-one joins. */
export function reachableTables(model: ModelDefinition, root: TableRef): Set<string> {
  const out = new Map<string, TableRef[]>();
  for (const j of model.joins) {
    const k = refKey(j.from.table);
    out.set(k, [...(out.get(k) ?? []), j.to.table]);
  }
  const seen = new Set([refKey(root)]);
  const queue = [refKey(root)];
  for (let k = queue.shift(); k !== undefined; k = queue.shift())
    for (const t of out.get(k) ?? []) {
      const key = refKey(t);
      if (!seen.has(key)) {
        seen.add(key);
        queue.push(key);
      }
    }
  return seen;
}
