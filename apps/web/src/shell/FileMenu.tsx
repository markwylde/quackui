import {
  Activity,
  AppWindow,
  ArrowLeft,
  Boxes,
  Database,
  FileBarChart2,
  FileCode2,
  FilePlus2,
  Gauge,
  History,
  House,
  Link2,
  LogOut,
  type LucideIcon,
  ScrollText,
  Send,
  Tags,
  UserRound,
  Users,
  UsersRound,
} from "lucide-react";
import { Fragment } from "react";
import { Link } from "react-router";
import { hasRole } from "@/auth";
import { cn } from "@/lib/utils";
import { useShell } from "./context";
import { FILE_PATH, type FilePage } from "./routes";
import { useWorkspaceState } from "./workspace";

type Item = { page: FilePage; label: string; icon: LucideIcon };

/** File menu items in groups, by role: New for editors and admins; Users, Groups, Attributes, Destinations, Share links, Audit log, Usage, Queries and Definitions for admins only. */
export function fileItems(role: "admin" | "editor" | "viewer"): Item[][] {
  const user = { role } as Parameters<typeof hasRole>[0];
  return [
    [
      { page: "home", label: "Home", icon: House },
      ...(hasRole(user, "editor") ? [{ page: "new" as const, label: "New", icon: FilePlus2 }] : []),
      { page: "reports", label: "Reports", icon: FileBarChart2 },
    ],
    [
      { page: "models", label: "Models", icon: Boxes },
      { page: "sources", label: "Sources", icon: Database },
      { page: "runs", label: "Runs", icon: History },
    ],
    [
      ...(hasRole(user, "admin")
        ? [
            { page: "users" as const, label: "Users", icon: Users },
            { page: "groups" as const, label: "Groups", icon: UsersRound },
            { page: "attributes" as const, label: "Attributes", icon: Tags },
            { page: "destinations" as const, label: "Destinations", icon: Send },
            { page: "shareLinks" as const, label: "Share links", icon: Link2 },
            { page: "embedding" as const, label: "Embedding", icon: AppWindow },
            { page: "audit" as const, label: "Audit log", icon: ScrollText },
            { page: "usage" as const, label: "Usage", icon: Activity },
            { page: "queries" as const, label: "Queries", icon: Gauge },
            { page: "definitions" as const, label: "Definitions", icon: FileCode2 },
          ]
        : []),
      { page: "account", label: "Account", icon: UserRound },
    ],
  ];
}

/** The dark File menu: Back to the active document, the File pages, and Sign out. */
export function FileMenu({ current }: { current: FilePage | null }) {
  const shell = useShell();
  const activeTitle = useWorkspaceState((s) => {
    const d = s.docs.find((x) => x.id === s.active);
    return d ? (d.title ?? "your document") : null;
  });
  return (
    <nav
      aria-label="File"
      className="flex w-[230px] shrink-0 flex-col overflow-y-auto bg-menu py-3 text-[13px] text-title-fg max-md:w-full max-md:flex-row max-md:overflow-x-auto max-md:py-0"
    >
      {activeTitle && (
        <button
          type="button"
          onClick={shell.back}
          title="Back to your documents (Esc)"
          className="mx-3 mb-3.5 flex shrink-0 items-center gap-2.5 border border-menu-line px-2.5 py-2 text-left hover:bg-menu-active max-md:m-1.5 max-md:py-1"
        >
          <ArrowLeft aria-hidden className="size-[15px] shrink-0" strokeWidth={2} />
          <span className="flex min-w-0 flex-col">
            <span className="text-[11px] text-menu-muted">Back to · Esc</span>
            <span className="truncate font-semibold max-md:max-w-32">{activeTitle}</span>
          </span>
        </button>
      )}
      {fileItems(shell.user.role).map((group, gi) => (
        <Fragment key={group[0]?.page ?? gi}>
          {gi > 0 && group.length > 0 && (
            <div className="mx-[18px] my-2 h-px shrink-0 bg-menu-line max-md:mx-0 max-md:h-auto max-md:w-px" />
          )}
          {group.map((it) => {
            const on = it.page === current;
            return (
              <Link
                key={it.page}
                to={FILE_PATH[it.page]}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "flex h-[38px] shrink-0 items-center gap-3 px-[18px] max-md:h-11 max-md:gap-2 max-md:px-3.5",
                  on
                    ? "bg-menu-active font-semibold text-title-fg shadow-[inset_3px_0_0_var(--color-accent)] max-md:shadow-[inset_0_-3px_0_var(--color-accent)]"
                    : "text-menu-fg hover:bg-menu-active",
                )}
              >
                <it.icon
                  aria-hidden
                  className={cn("size-[17px]", on ? "text-accent" : "text-menu-muted")}
                  strokeWidth={1.8}
                />
                {it.label}
              </Link>
            );
          })}
        </Fragment>
      ))}
      <div className="flex-1" />
      <button
        type="button"
        onClick={() => void shell.signOut()}
        className="flex h-9 shrink-0 items-center gap-3 px-[18px] text-left text-menu-fg hover:bg-menu-active max-md:h-11 max-md:gap-2 max-md:px-3.5"
      >
        <LogOut aria-hidden className="size-[17px] text-menu-muted" strokeWidth={1.8} />
        Sign out
      </button>
      <div className="px-[18px] pt-1.5 text-xs text-menu-muted max-md:hidden">QuackUI · v0.1</div>
    </nav>
  );
}
