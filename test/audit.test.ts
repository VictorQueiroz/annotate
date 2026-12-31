// The margins are only worth something if they hold, so they are tried on invented worlds where the truth is known.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chances, draw, estimate } from "../src/audit.ts";

/** A small random generator, so a failure can be repeated. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
function trial(o: { n: number; budget: number; truth: number; right: number; honest: boolean; bias?: boolean }) {
  const next = random(7),
    runs = 1000;
  let held = 0,
    width = 0,
    off = 0,
    model = 0;
  for (let run = 0; run < runs; run++) {
    const y = new Uint8Array(o.n),
      f = new Uint8Array(o.n),
      sure = new Float64Array(o.n);
    let truth = 0,
      said = 0;
    for (let i = 0; i < o.n; i++) {
      y[i] = +(next() < o.truth);
      // Some tasks are hard. An honest model knows which.
      const easy = next() < 0.7,
        right = easy ? Math.min(1, o.right + 0.5 * (1 - o.right)) : Math.max(0, o.right - 1.17 * (1 - o.right));
      const wrong = next() >= right && (!o.bias || y[i] === 0);
      f[i] = wrong ? 1 - y[i] : y[i];
      sure[i] = o.honest ? right : next();
      truth += y[i];
      said += f[i];
    }
    const pi = chances(sure, o.budget),
      checked = [];
    for (let i = 0; i < o.n; i++) if (next() < pi[i]) checked.push({ said: !!f[i], is: !!y[i], chance: pi[i] });
    const e = estimate(o.n, said, checked),
      real = truth / o.n;
    if (e.low <= real && real <= e.high) held++;
    width += (e.high - e.low) / 2 / runs;
    off += (e.share - real) / runs;
    if (Math.abs(said / o.n - real) < (e.high - e.low) / 2) model++;
  }
  return { held: held / runs, width, off, model: model / runs };
}

await test("chances add up to the budget, and nothing is impossible", () => {
  const next = random(1);
  for (const [n, budget] of [
    [1000, 100],
    [50, 45],
    [20, 30],
    [100_000, 100],
  ] as const) {
    const pi = chances(
      Float64Array.from({ length: n }, () => next() ** 4),
      budget,
    );
    const sum = pi.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - Math.min(n, budget)) < 1e-6, `${n} ${budget} ${sum}`);
    assert.ok(pi.every((p) => p > 0 && p <= 1));
    assert.ok(n <= budget || Math.min(...pi.slice(0, 1000)) >= (0.5 * budget) / n - 1e-3);
  }
  assert.ok(chances(new Float64Array(10).fill(1), 5).every((p) => Math.abs(p - 0.5) < 1e-9));
  const one = chances(
    Float64Array.from({ length: 100 }, (_, i) => (i ? 1 : 0)),
    10,
  );
  assert.equal(one[0], 1, "the one doubtful task is certain to be picked");
});
await test("a draw can be repeated", () => {
  assert.equal(draw("s", "a"), draw("s", "a"));
  assert.notEqual(draw("s", "a"), draw("t", "a"));
  const mean = Array.from({ length: 5000 }, (_, i) => draw("s", `${i}`)).reduce((a, b) => a + b) / 5000;
  assert.ok(Math.abs(mean - 0.5) < 0.02);
});
await test("the margins hold: about 95 of 100 contain the truth", () => {
  const worlds = {
    "a good model that knows its doubts": { n: 5000, budget: 100, truth: 0.3, right: 0.9, honest: true },
    "a good model with random confidence": { n: 5000, budget: 100, truth: 0.3, right: 0.9, honest: false },
    "a model that errs in one direction": { n: 5000, budget: 100, truth: 0.3, right: 0.8, honest: true, bias: true },
    "a useless model": { n: 5000, budget: 100, truth: 0.5, right: 0.5, honest: false },
    "a nearly perfect model": { n: 5000, budget: 100, truth: 0.3, right: 0.99, honest: true },
    "a rare label": { n: 5000, budget: 100, truth: 0.03, right: 0.95, honest: true },
    "a small job": { n: 200, budget: 100, truth: 0.4, right: 0.85, honest: true },
    "few checks": { n: 2000, budget: 30, truth: 0.4, right: 0.85, honest: true },
  };
  for (const [name, world] of Object.entries(worlds)) {
    const r = trial(world);
    console.log(
      `    ${name}: ${(r.held * 100).toFixed(1)}% held, ±${(r.width * 100).toFixed(1)} points, off by ${(r.off * 100).toFixed(2)}`,
    );
    assert.ok(r.held >= 0.93, `${name}: only ${r.held}`);
    assert.ok(Math.abs(r.off) < 0.015, `${name}: off by ${r.off}`);
  }
});
await test("a good model saves work, and checking everything leaves no doubt", () => {
  const world = { n: 5000, budget: 100, truth: 0.3, honest: true };
  assert.ok(trial({ ...world, right: 0.92 }).width < 0.8 * trial({ ...world, right: 0.5 }).width);
  const all = Array.from({ length: 40 }, (_, i) => ({ said: i < 10, is: i < 20, chance: 1 }));
  const e = estimate(40, 10, all);
  assert.deepEqual([e.share.toFixed(9), e.low.toFixed(9), e.high.toFixed(9)], Array(3).fill("0.500000000"));
  assert.ok(
    estimate(
      1000,
      0,
      Array<{ said: boolean; is: boolean; chance: number }>(100).fill({ said: false, is: false, chance: 0.1 }),
    ).high > 0.02,
    "never certain",
  );
});
