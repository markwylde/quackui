#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { ensureSamples } from "./runner.ts";
import type { Scale } from "./scale.ts";

const { values } = parseArgs({
  options: {
    dir: {
      type: "string",
      default: process.env.QUACKUI_DATA_DIR
        ? `${process.env.QUACKUI_DATA_DIR}/samples`
        : "./data/samples",
    },
    scale: { type: "string", default: process.env.QUACKUI_SAMPLE_SCALE ?? "medium" },
  },
});
if (!["small", "medium", "large"].includes(values.scale as string)) {
  console.error(`--scale must be small, medium or large (got ${values.scale})`);
  process.exit(2);
}
const started = performance.now();
const result = await ensureSamples({
  dir: values.dir as string,
  scale: values.scale as Scale,
  log: console.log,
});
const secs = ((performance.now() - started) / 1000).toFixed(1);
console.log(
  result.regenerated ? `Generated samples in ${secs}s` : "Samples already current",
  result.manifest,
);
