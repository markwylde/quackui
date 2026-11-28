import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureSamples } from "@quackui/seed";
import { type IntrospectResult, introspect } from "../src/index.ts";

let samples: Promise<{ dir: string; retail: IntrospectResult; web: IntrospectResult }> | null =
  null;

/** Small samples generated once per test process, plus their introspection. */
export function smallSamples() {
  samples ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "quackui-catalog-"));
    await ensureSamples({ dir, scale: "small" });
    const retail = await introspect(join(dir, "retail.duckdb"), { roots: [dir] });
    const web = await introspect(join(dir, "web_analytics.duckdb"), { roots: [dir] });
    return { dir, retail, web };
  })();
  return samples;
}
