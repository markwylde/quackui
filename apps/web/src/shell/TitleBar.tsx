import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Search } from "lucide-react";
import { Link } from "react-router";
import { api } from "@/lib/api";
import logo from "@/logo.svg";
import { useShell } from "./context";
import { useHostRef } from "./slots";

export const ROLE_LABEL = { admin: "Admin", editor: "Editor", viewer: "Viewer" } as const;

/**
 * The 40px dark title bar: the logo (File › Home), quick access while editing, search in the
 * centre, the sample-data indicator, the role and the signed-in user (File › Account).
 */
export function TitleBar({ workspace }: { workspace: boolean }) {
  const shell = useShell();
  const modeRef = useHostRef("mode");
  const qatRef = useHostRef("qat");
  const { user } = shell;
  const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
  return (
    // Three columns, the outer two equal: the search box sits at the window's centre whatever
    // the quick-access buttons and the user's name take up.
    <header className="grid h-10 shrink-0 grid-cols-[minmax(max-content,1fr)_minmax(26px,520px)_minmax(max-content,1fr)] items-center gap-2.5 bg-title px-3 text-xs text-title-fg max-sm:grid-cols-[auto_1fr_auto]">
      <div className="flex min-w-0 items-center gap-2.5 justify-self-start">
        <Link
          to="/home"
          aria-label="QuackUI home"
          className="flex items-center gap-2 text-[13px] font-bold text-title-fg"
        >
          <img src={logo} alt="" className="size-5 rounded-[5px]" />
          QuackUI
        </Link>
        {workspace && (
          <div
            ref={qatRef}
            aria-label="Quick access"
            role="toolbar"
            className="ml-1 flex gap-0.5 border-l border-title-line pl-2 empty:hidden"
          />
        )}
      </div>
      <div className="flex min-w-0 justify-center max-sm:justify-end">
        <button
          type="button"
          onClick={shell.search}
          aria-keyshortcuts="Control+K Meta+K"
          aria-label="Search reports, models, fields and commands"
          className="flex h-[26px] w-full items-center gap-2 border border-title-line bg-title-field px-2.5 text-title-muted hover:border-title-muted max-sm:w-[26px] max-sm:justify-center max-sm:px-0"
        >
          <Search aria-hidden className="size-[13px] shrink-0" strokeWidth={2} />
          <span className="flex-1 truncate text-left max-sm:hidden">
            Search reports, models, fields and commands
          </span>
          <span className="text-[11px] max-sm:hidden">{isMac ? "⌘K" : "Ctrl K"}</span>
        </button>
      </div>
      <div className="flex min-w-0 items-center gap-2.5 justify-self-end">
        {workspace && <div ref={modeRef} className="flex empty:hidden" />}
        <SampleIndicator />
        <span className="max-lg:sr-only bg-title-badge px-2 py-0.5 text-[11px] font-semibold text-title-badge-fg">
          {ROLE_LABEL[user.role]}
        </span>
        <Link
          to="/account"
          title="Account, theme and sign out"
          className="flex items-center gap-2 px-1.5 py-[3px] text-title-fg hover:bg-title-field"
        >
          <span className="hidden lg:inline">{user.displayName}</span>
          <span className="flex size-6 items-center justify-center rounded-full bg-accent font-bold text-[#1c1b18]">
            {user.displayName.slice(0, 1).toUpperCase()}
          </span>
          <ChevronDown aria-hidden className="size-2.5 text-title-muted" strokeWidth={3} />
        </Link>
      </div>
    </header>
  );
}

/** A quiet indicator while sample data is generating; Home shows the detail. */
function SampleIndicator() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    refetchInterval: (q) => {
      const s = q.state.data?.samples.status;
      return s === "generating" || s === "pending" || s === undefined ? 3000 : false;
    },
  });
  const s = health.data?.samples;
  if (!s) return null;
  if (s.status === "generating" || s.status === "pending")
    return (
      <Link
        to="/home"
        role="status"
        className="flex items-center gap-1.5 text-[11px] text-title-muted hover:text-title-fg"
      >
        <span aria-hidden className="size-[7px] animate-pulse rounded-full bg-accent" />
        Preparing sample data
      </Link>
    );
  if (s.status === "failed")
    return (
      <Link
        to="/home"
        role="status"
        title={s.error}
        className="flex items-center gap-1.5 text-[11px] text-title-muted hover:text-title-fg"
      >
        <span aria-hidden className="size-[7px] rounded-full bg-[#f39a8f]" />
        Sample data failed
      </Link>
    );
  return null;
}

/** A 28px icon button for the quick access toolbar. */
export function QatButton({
  label,
  onClick,
  disabled,
  children,
  shortcut,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
  shortcut?: string;
}) {
  return (
    <button
      type="button"
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 items-center justify-center text-[#d6d3ca] hover:bg-title-field disabled:opacity-35 [&_svg]:size-[15px]"
    >
      {children}
    </button>
  );
}
