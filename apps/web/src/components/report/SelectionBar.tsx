import { type ActiveSelection, valueLabel } from "@quackui/report";
import { X } from "lucide-react";

/** The tab's cross-filter selections, each removable, with Clear all (cross-filter). */
export function SelectionBar({
  selections,
  label,
  blockName,
  onClear,
  onClearAll,
}: {
  selections: ActiveSelection[];
  label: (id: string) => string;
  blockName: (blockId: string) => string;
  onClear: (blockId: string) => void;
  onClearAll: () => void;
}) {
  if (!selections.length) return null;
  return (
    <section
      aria-label="Filtered by"
      className="flex flex-wrap items-center gap-1.5 text-xs text-fg-2"
    >
      <span className="font-medium text-fg">Filtered by</span>
      {selections.map(({ block, terms }) => {
        const text = terms.map((t) => `${label(t.field)}: ${valueLabel(t.value)}`).join(", ");
        return (
          <span
            key={block.id}
            title={`Selected in ${blockName(block.id)}`}
            className="flex items-center gap-1 rounded-full border border-duck-300 bg-duck-50 py-0.5 pr-0.5 pl-2 text-fg"
          >
            {text}
            <button
              type="button"
              aria-label={`Remove ${text}`}
              onClick={() => onClear(block.id)}
              className="rounded-full p-0.5 hover:bg-duck-100"
            >
              <X className="size-3" />
            </button>
          </span>
        );
      })}
      <button type="button" className="underline" onClick={onClearAll}>
        Clear all
      </button>
    </section>
  );
}
