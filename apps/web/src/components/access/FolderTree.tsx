import type { Folder, User } from "@quackui/shared";
import { ChevronDown, ChevronRight, Folder as FolderIcon, FolderLock, Layers } from "lucide-react";
import { type ReactNode, useState } from "react";
import { type FolderNode, folderLabel, isPrivateRoot } from "@/lib/folders";
import { cn } from "@/lib/utils";

export type FolderSection = { label?: string; nodes: FolderNode[] };

/** The "All reports" entry above the folders. */
export const ALL = "";

/**
 * File › Reports' folder tree: All reports, then each section of folders (shared and My reports,
 * and for admins every user's private folders). Rows are 28px, indented 16px per level, with the
 * selection shown as a left rule.
 */
export function FolderTree({
  sections,
  selected,
  onSelect,
  user,
  counts,
}: {
  sections: FolderSection[];
  selected: string;
  onSelect: (id: string) => void;
  user: User;
  /** Reports listed for each folder, when known. */
  counts?: Map<string, number>;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const row = (node: FolderNode, depth: number): ReactNode => {
    const f = node.folder;
    const open = !collapsed.has(f.id);
    const label = folderLabel(f, user);
    const count = counts?.get(f.id) ?? f.reportCount;
    return (
      <li key={f.id}>
        <Row
          depth={depth}
          selected={selected === f.id}
          onSelect={() => onSelect(f.id)}
          icon={isPrivateRoot(f) ? <FolderLock /> : <FolderIcon />}
          label={label}
          count={count}
          toggle={
            node.children.length > 0
              ? { open, label: `${open ? "Collapse" : "Expand"} ${label}`, run: () => toggle(f.id) }
              : undefined
          }
        />
        {open && node.children.length > 0 && <ul>{node.children.map((c) => row(c, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <nav aria-label="Folders" className="flex flex-col py-1.5 text-xs">
      <ul>
        <li>
          <Row
            depth={0}
            selected={selected === ALL}
            onSelect={() => onSelect(ALL)}
            icon={<Layers />}
            label="All reports"
          />
        </li>
      </ul>
      {sections.map((s, i) =>
        s.nodes.length ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: sections are fixed and ordered
          <div key={i} className="mt-1.5 border-t border-line-soft pt-1.5">
            {s.label && (
              <h3 className="px-3 pt-1 pb-1 text-[11px] font-semibold tracking-[0.04em] text-fg-4 uppercase">
                {s.label}
              </h3>
            )}
            <ul>{s.nodes.map((n) => row(n, 0))}</ul>
          </div>
        ) : null,
      )}
    </nav>
  );
}

function Row({
  depth,
  selected,
  onSelect,
  icon,
  label,
  count,
  toggle,
}: {
  depth: number;
  selected: boolean;
  onSelect: () => void;
  icon: ReactNode;
  label: string;
  count?: number;
  toggle?: { open: boolean; label: string; run: () => void };
}) {
  return (
    <div
      className={cn(
        "flex h-7 items-center pr-3",
        selected
          ? "bg-selected font-semibold text-fg shadow-[inset_2px_0_0_var(--color-accent-rule)]"
          : "text-fg-2 hover:bg-hover",
      )}
      style={{ paddingLeft: 4 + depth * 16 }}
    >
      {toggle ? (
        <button
          type="button"
          aria-label={toggle.label}
          aria-expanded={toggle.open}
          onClick={toggle.run}
          className="flex size-5 shrink-0 items-center justify-center text-fg-4 [&_svg]:size-3.5"
        >
          {toggle.open ? <ChevronDown /> : <ChevronRight />}
        </button>
      ) : (
        <span className="size-5 shrink-0" />
      )}
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={onSelect}
        title={label}
        className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
      >
        <span aria-hidden className="flex shrink-0 text-fg-4 [&_svg]:size-3.5">
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count !== undefined && (
          <span aria-hidden className="shrink-0 text-[11px] font-normal text-fg-4 tabular">
            {count}
          </span>
        )}
      </button>
    </div>
  );
}

/** The folder with this id, if listed. */
export const findFolder = (folders: Folder[] | undefined, id: string | null) =>
  (id && folders?.find((f) => f.id === id)) || null;
