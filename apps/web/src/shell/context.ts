import type { User } from "@quackui/shared";
import { createContext, useContext } from "react";
import type { Prompt } from "@/browser/decisions";
import type { ThemeChoice } from "@/lib/theme";
import type { FilePage } from "./routes";
import type { DocMode, DocRef } from "./workspace";

/** What the window can do, for the chrome, File pages and documents. */
export type ShellApi = {
  user: User;
  theme: ThemeChoice;
  setTheme: (choice: ThemeChoice) => void;
  confirmLeave: (ids: string[], prompt?: Prompt) => Promise<boolean>;
  /** Opens a document as a tab (or switches to it) and shows it. */
  openDoc: (
    ref: DocRef,
    mode?: DocMode,
    opts?: { data?: unknown; search?: string; commit?: boolean },
  ) => void | Promise<void>;
  /** Closes a tab, asking first if it has unsaved changes. Resolves false if cancelled. */
  closeDoc: (id: string, prompt?: Prompt) => Promise<boolean>;
  /** Closes a tab without asking (the thing it shows was deleted). */
  dropDoc: (ref: DocRef) => void;
  /** Switches a document between Reading and Editing (asking first when leaving Editing). */
  setMode: (id: string, mode: DocMode, prompt?: Prompt) => Promise<boolean>;
  /** Shows a File page; open documents stay open. */
  openFile: (page?: FilePage, search?: string) => void | Promise<void>;
  /** Back to the active document from File. */
  back: () => void | Promise<void>;
  signOut: (prompt?: Prompt) => Promise<void>;
  /** Opens the search and command palette. */
  search: () => void;
};

export const ShellContext = createContext<ShellApi | null>(null);

export function useShell(): ShellApi {
  const s = useContext(ShellContext);
  if (!s) throw new Error("useShell outside the desktop shell");
  return s;
}
