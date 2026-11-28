import { modelWriteFeaturesUsed, WRITE_FEATURES, writeFeaturesUsed } from "@quackui/shared";
import { HttpError } from "./http.ts";

/**
 * Refuses a save when the stored or submitted definition uses a feature the client didn't
 * declare it can round-trip (design D6). `previous` is the stored raw JSON.
 */
export function checkWriteFeatures(
  declared: string[] | undefined,
  submitted: unknown,
  previous?: unknown,
  kind: "report" | "model" = "report",
) {
  const usedBy = kind === "model" ? modelWriteFeaturesUsed : writeFeaturesUsed;
  const known = new Set<string>(WRITE_FEATURES);
  const have = new Set(declared ?? []);
  const used = new Set([...usedBy(submitted), ...usedBy(previous)]);
  const missing = [...used].filter((f) => known.has(f) && !have.has(f)).sort();
  if (missing.length)
    throw new HttpError(
      409,
      "unsupported_write_features",
      `Reload or upgrade the editor: this ${kind} uses features it can't save`,
      { missing },
    );
}
