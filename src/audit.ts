// Which tasks a person checks, and what their annotations say about all the labels of a model. The papers are in PAPERS.md.
import { createHash } from "node:crypto";

/** One label of the model, for one question with one annotation. */
export interface Guess {
  task: string;
  value: string;
  /** How sure the model said it was, from 0 to 1. */
  confidence: number;
}
export interface Pick {
  task: string;
  material: string;
  /** What the model said. The person does not see it. */
  value: string;
  /** How likely this task was to be picked. The estimate needs it. */
  chance: number;
}

/**
 * How likely each task is to be picked, so that `budget` are expected. Half of the budget is spread evenly, so every
 * task can be picked. The other half goes where the model expects to be wrong (active and confidence-driven inference).
 */
export function chances(confidences: Float64Array, budget: number, even = 0.5): Float64Array {
  const n = confidences.length,
    out = new Float64Array(n);
  if (budget >= n) return out.fill(1);
  const doubt = confidences.map((c) => Math.sqrt(1 - Math.min(Math.max(c, 0), 1)));
  if (!doubt.some((d) => d > 0)) doubt.fill(1);
  // Tasks that would pass 1 are certain. What they do not use goes to the others.
  let scale = 0;
  for (let certain = -1, now = 0; now !== certain;) {
    certain = now;
    let left = budget,
      doubts = 0,
      others = 0;
    for (let i = 0; i < n; i++)
      if (out[i] === 1) left--;
      else ((doubts += doubt[i]!), others++);
    const base = (even * left) / others;
    scale = doubts ? ((1 - even) * left) / doubts : 0;
    const rest = doubts ? base : left / others;
    for (let i = 0; i < n; i++) if (out[i] !== 1) out[i] = Math.min(1, rest + scale * doubt[i]!);
    now = 0;
    for (const c of out) if (c === 1) now++;
  }
  return out;
}
/** A number from 0 to 1 that depends only on the seed and the task, so a draw can be repeated and checked. */
export const draw = (seed: string, task: string) =>
  createHash("sha256").update(`${seed}\n${task}`).digest().readUIntBE(0, 6) / 2 ** 48;

export interface Estimate {
  share: number;
  low: number;
  high: number;
}
/** The 97.5% point of Student's t, close enough from 3 degrees of freedom on. */
function t975(df: number) {
  const z = 1.959964;
  return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2);
}
/**
 * The share of all `n` tasks for which something is true, by the person's judgment. `said` is how many tasks the model
 * said it of. Each checked task has the model's word, the person's, and its chance.
 *
 * It corrects the model's count by the errors found, each weighted by 1 / chance. How much the model counts is chosen
 * from the data: nothing when it is useless, so it never does worse than ignoring it. The margin is about these `n`
 * tasks, so it is zero when a person checked all of them.
 */
export function estimate(n: number, said: number, checked: { said: boolean; is: boolean; chance: number }[]): Estimate {
  const m = checked.length;
  if (m < 5 && m < n) return { share: NaN, low: 0, high: 1 };
  const all = checked.map(({ said, is, chance }) => ({ f: +said, y: +is, w: 1 / chance }));
  // A regression of the person's word on the model's, weighted by what each task adds to the variance.
  const weight = all.some((a) => a.w > 1) ? (a: (typeof all)[0]) => a.w * (a.w - 1) : () => 1;
  let sw = 0,
    sf = 0,
    sy = 0;
  for (const a of all) {
    const w = weight(a);
    sw += w;
    sf += w * a.f;
    sy += w * a.y;
  }
  let ff = 0,
    fy = 0;
  for (const a of all) {
    const w = weight(a);
    ff += w * (a.f - sf / sw) ** 2;
    fy += w * (a.f - sf / sw) * (a.y - sy / sw);
  }
  const trust = ff > 0 ? Math.min(1, Math.max(0, fy / ff)) : 1,
    base = sy / sw - (trust * sf) / sw;
  let total = n * base + trust * said,
    variance = 0,
    weights = 0;
  for (const a of all) {
    const error = a.y - base - trust * a.f;
    total += error * a.w;
    variance += a.w * (a.w - 1) * error ** 2;
    weights += a.w;
  }
  // Without this, a sample that happens to hold no error would claim to be certain about all the others. It adds one
  // unseen error in each direction, of average weight.
  const usual = weights / m;
  variance = (variance * m) / Math.max(1, m - 2) + 2 * usual * (usual - 1);
  const margin = (t975(Math.max(3, m - 2)) * Math.sqrt(variance)) / n,
    clip = (v: number) => Math.min(1, Math.max(0, v)),
    share = clip(total / n);
  return { share, low: clip(total / n - margin), high: clip(total / n + margin) };
}
