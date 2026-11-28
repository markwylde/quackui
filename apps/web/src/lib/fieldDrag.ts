/**
 * The field being dragged from the field tree. `dataTransfer` can't be read while hovering, so
 * drop targets look here to show markers and refusals before the drop.
 */
export type DraggedField = { kind: "dimension" | "measure" | "hierarchy"; id: string };

let active: DraggedField | null = null;

const listeners = new Set<() => void>();

function setActive(field: DraggedField | null) {
  if (active === field) return;
  active = field;
  for (const listener of listeners) listener();
}

export const fieldDrag = {
  start(f: DraggedField) {
    setActive(f);
  },
  end() {
    setActive(null);
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get(): DraggedField | null {
    return active;
  },
};
