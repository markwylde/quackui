/** The copied block, shared by every report builder in this browser (copy-paste design D2). */
import { type BlockEnvelope, parseEnvelope } from "@quackui/report";
import { useSyncExternalStore } from "react";

export const CLIPBOARD_KEY = "quackui.blockClipboard";

const listeners = new Set<() => void>();
// Snapshots are cached by their text so React sees a stable value between changes.
let cached: { text: string | null; envelope: BlockEnvelope | null } = {
  text: null,
  envelope: null,
};

// The last copy made here, for when storage is blocked or full.
let memory: string | null = null;

function readText(): string | null {
  if (memory !== null) return memory;
  try {
    return localStorage.getItem(CLIPBOARD_KEY);
  } catch {
    return null;
  }
}

/** The copied block, or null when there is none (or storage is unavailable). */
export function readClipboard(): BlockEnvelope | null {
  const text = readText();
  if (text !== cached.text) cached = { text, envelope: parseEnvelope(text) };
  return cached.envelope;
}

/** Keeps a copied block for every builder in this browser. */
export function writeClipboard(envelope: BlockEnvelope) {
  const text = JSON.stringify(envelope);
  try {
    localStorage.setItem(CLIPBOARD_KEY, text);
    memory = null;
  } catch {
    // Storage full or blocked: the copy still serves this page until it reloads.
    memory = text;
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another browser tab copied a block.
  const onStorage = (e: StorageEvent) => {
    if (e.key === CLIPBOARD_KEY || e.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The copied block, kept current as this or another browser tab copies. */
export function useBlockClipboard(): BlockEnvelope | null {
  return useSyncExternalStore(subscribe, readClipboard, () => null);
}
