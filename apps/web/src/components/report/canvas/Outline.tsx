import {
  blockParts,
  canReorder,
  movePartField,
  type Part,
  partField,
  partKey,
  removePartField,
  samePart,
} from "@quackui/report";
import { type Block, CHART_TEMPLATES, type DataBlock, isDataBlock } from "@quackui/shared";
import {
  BarChart3,
  ChevronDown,
  ChevronRight,
  Columns3,
  Gauge,
  Grid3x3,
  Image as ImageIcon,
  Rows3,
  Sigma,
  Table2,
  Tag,
  Type,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { BLOCK_TYPE_LABEL, blockTitle } from "../BlockView";

type Item = { block: Block; part?: Part; key: string };

/** A block's parts; text and images have none. */
const partsOf = (b: Block) => (isDataBlock(b) ? blockParts(b) : []);

const keyOf = (b: Block, p?: Part) => (p ? `${b.id}/${partKey(p)}` : b.id);

const PART_ICON = {
  column: Columns3,
  axis: Tag,
  legend: Tag,
  value: Sigma,
  row: Rows3,
  crossColumn: Columns3,
  kpiValue: Sigma,
  chartRole: Tag,
} as const;

/** How a part is named in the Outline: its field, with the role where that helps. */
export function partName(block: DataBlock, part: Part, label: (id: string) => string): string {
  const field = partField(block, part);
  const name = field ? label(field) : "";
  switch (part.kind) {
    case "axis":
      return `Axis: ${name}`;
    case "legend":
      return `Legend: ${name}`;
    case "chartRole": {
      const role =
        block.type === "chart" &&
        CHART_TEMPLATES[block.chart].roles.find((entry) => entry.id === part.role);
      const roleLabel = role ? role.label : part.role;
      return name ? `${roleLabel}: ${name}` : roleLabel;
    }
    case "value":
      return block.type === "chart" ? `Value: ${name}` : name;
    case "kpiValue":
      return `Value: ${name}`;
    default:
      return name;
  }
}

/**
 * The report's blocks as a tree of their parts, in sync with the selection. It is the keyboard
 * path to everything on the canvas: arrows move, Enter selects, Delete removes, Alt+Up/Down
 * reorders a part.
 */
export function Outline({
  blocks,
  selected,
  part,
  label,
  select,
  removeBlock,
  setBlock,
  isMeasure,
}: {
  blocks: Block[];
  selected: string | null;
  part?: Part;
  label: (id: string) => string;
  select: (id: string | null, part?: Part) => void;
  removeBlock: (b: Block) => void;
  setBlock: (b: Block) => void;
  isMeasure: (id: string) => boolean;
}) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const tree = useRef<HTMLDivElement>(null);

  // The selected block opens, and the focus follows the selection.
  useEffect(() => {
    if (!selected) return;
    if (part) setOpen((o) => (o.has(selected) ? o : new Set(o).add(selected)));
    const b = blocks.find((x) => x.id === selected);
    if (b) setFocus(keyOf(b, part));
  }, [selected, part, blocks]);

  const items: Item[] = blocks.flatMap((block) => [
    { block, key: block.id },
    ...(open.has(block.id)
      ? partsOf(block).map((p) => ({ block, part: p, key: keyOf(block, p) }))
      : []),
  ]);
  const current = items.find((i) => i.key === focus) ?? items[0];

  const focusKey = (key: string) => {
    setFocus(key);
    requestAnimationFrame(() =>
      tree.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus(),
    );
  };
  const toggle = (id: string, to?: boolean) =>
    setOpen((o) => {
      const n = new Set(o);
      if (to ?? !n.has(id)) n.add(id);
      else n.delete(id);
      return n;
    });

  const onKey = (e: KeyboardEvent) => {
    if (!current) return;
    const i = items.indexOf(current);
    const { block, part: p } = current;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        e.preventDefault();
        if (e.altKey) {
          if (!p || !canReorder(p) || !isDataBlock(block)) return;
          const field = partField(block, p);
          if (!field) return;
          const next = movePartField(block, p, e.key === "ArrowUp" ? -1 : 1);
          if (next === block) return;
          setBlock(next);
          select(block.id, p);
          return;
        }
        const next = items[i + (e.key === "ArrowDown" ? 1 : -1)];
        if (next) focusKey(next.key);
        return;
      }
      case "ArrowRight":
        e.preventDefault();
        if (!p && !open.has(block.id)) toggle(block.id, true);
        else if (!p) {
          const child = items[i + 1];
          if (child?.part) focusKey(child.key);
        }
        return;
      case "ArrowLeft":
        e.preventDefault();
        if (p) focusKey(block.id);
        else toggle(block.id, false);
        return;
      case "Enter":
      case " ":
        e.preventDefault();
        select(block.id, p);
        return;
      case "Delete":
      case "Backspace": {
        e.preventDefault();
        if (!p || !isDataBlock(block)) {
          removeBlock(block);
          return;
        }
        const field = partField(block, p);
        if (!field) return;
        setBlock(removePartField(block, p, isMeasure(field)));
        select(block.id);
        focusKey(block.id);
        return;
      }
    }
  };

  return (
    <div ref={tree} role="tree" aria-label="Blocks on the page" onKeyDown={onKey} className="py-1">
      {items.map((it) => {
        const isSel = it.block.id === selected && samePart(it.part, part);
        const Icon = it.part
          ? PART_ICON[it.part.kind]
          : it.block.type === "table"
            ? Table2
            : it.block.type === "crosstab"
              ? Grid3x3
              : it.block.type === "text"
                ? Type
                : it.block.type === "image"
                  ? ImageIcon
                  : it.block.type === "kpi"
                    ? Gauge
                    : BarChart3;
        const expandable = !it.part && partsOf(it.block).length > 0;
        return (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the tree handles keys for its items
          <div
            key={it.key}
            data-key={it.key}
            role="treeitem"
            aria-level={it.part ? 2 : 1}
            aria-selected={isSel}
            aria-expanded={expandable ? open.has(it.block.id) : undefined}
            tabIndex={it === current ? 0 : -1}
            onFocus={() => setFocus(it.key)}
            onClick={() => {
              setFocus(it.key);
              select(it.block.id, it.part);
            }}
            style={{ paddingLeft: it.part ? 28 : 4 }}
            className={cn(
              "flex h-7 cursor-default items-center gap-1.5 pr-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-accent-rule focus-visible:ring-inset",
              isSel
                ? "bg-selected font-semibold text-fg shadow-[inset_2px_0_0_var(--color-accent-rule)]"
                : "text-fg-2 hover:bg-hover",
            )}
          >
            {!it.part && (
              <button
                type="button"
                tabIndex={-1}
                aria-hidden
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(it.block.id);
                }}
                className={cn("flex size-4 items-center text-fg-4", !expandable && "invisible")}
              >
                {open.has(it.block.id) ? (
                  <ChevronDown className="size-3.5" />
                ) : (
                  <ChevronRight className="size-3.5" />
                )}
              </button>
            )}
            <Icon className="size-3.5 shrink-0 text-fg-4" aria-hidden />
            <span className="min-w-0 flex-1 truncate">
              {it.part && isDataBlock(it.block)
                ? partName(it.block, it.part, label)
                : blockTitle(it.block, label)}
            </span>
            {!it.part && (
              <span className="shrink-0 text-[11px] font-normal text-fg-4">
                {BLOCK_TYPE_LABEL[it.block.type]}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
