import { describe, expect, test } from "bun:test";
import { Rng, shuffled, WeightedSampler, zipfWeights } from "../src/prng.ts";

describe("Rng", () => {
  test("same seed and stream give the same sequence", () => {
    const a = new Rng("s", "t");
    const b = new Rng("s", "t");
    const xs = Array.from({ length: 1000 }, () => a.nextU32());
    const ys = Array.from({ length: 1000 }, () => b.nextU32());
    expect(xs).toEqual(ys);
  });

  test("streams are independent", () => {
    const a = new Rng("s", "sales");
    const b = new Rng("s", "returns");
    expect(Array.from({ length: 10 }, () => a.nextU32())).not.toEqual(
      Array.from({ length: 10 }, () => b.nextU32()),
    );
  });

  test("pinned first values (changing these changes every sample: bump GENERATOR_VERSION)", () => {
    const r = new Rng("quackui", "pin");
    expect([r.nextU32(), r.nextU32(), r.nextU32()]).toEqual([3235907278, 3806612171, 1865141043]);
  });

  test("next is uniform-ish in [0,1) and int respects bounds", () => {
    const r = new Rng("s", "u");
    let sum = 0;
    for (let i = 0; i < 100_000; i++) {
      const x = r.next();
      expect(x >= 0 && x < 1).toBe(true);
      sum += x;
      const k = r.int(3, 7);
      expect(k >= 3 && k <= 7).toBe(true);
    }
    expect(sum / 100_000).toBeCloseTo(0.5, 1);
  });

  test("poisson mean matches lambda", () => {
    const r = new Rng("s", "p");
    for (const lambda of [0.5, 3, 50]) {
      let s = 0;
      for (let i = 0; i < 50_000; i++) s += r.poisson(lambda);
      expect(Math.abs(s / 50_000 - lambda) / lambda).toBeLessThan(0.05);
    }
  });
});

describe("samplers", () => {
  test("weighted sampler follows weights", () => {
    const s = new WeightedSampler([1, 3]);
    const r = new Rng("s", "w");
    let ones = 0;
    for (let i = 0; i < 40_000; i++) ones += s.sample(r);
    expect(ones / 40_000).toBeCloseTo(0.75, 1);
  });

  test("zipf is a long tail", () => {
    const w = zipfWeights(100, 1.15);
    const total = w.reduce((a, b) => a + b, 0);
    const top20 = w.slice(0, 20).reduce((a, b) => a + b, 0);
    expect(top20 / total).toBeGreaterThan(0.6);
  });

  test("shuffle is a deterministic permutation", () => {
    const items = Array.from({ length: 50 }, (_, i) => i);
    const a = shuffled(new Rng("s", "x"), items);
    expect(a).toEqual(shuffled(new Rng("s", "x"), items));
    expect([...a].sort((x, y) => x - y)).toEqual(items);
  });
});
