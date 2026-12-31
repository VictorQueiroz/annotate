// How far people agree with each other, beyond what guessing would give. The papers are in PAPERS.md.
import type { Estimate } from "./audit.ts";

export interface Agreed {
  /** How many tasks both annotated. */
  tasks: number;
  same: number;
  /** The share of equal answers, with a 95% margin. */
  share: Estimate;
  /** Cohen's κ, or null where it does not exist, because both always gave the same one answer. */
  kappa: Estimate | null;
}
/** Wilson's 95% margin. It also holds for few tasks, and when all are equal. */
function wilson(same: number, n: number): Estimate {
  const z2 = 1.959964 ** 2,
    p = same / n,
    middle = (p + z2 / (2 * n)) / (1 + z2 / n),
    half = (Math.sqrt(z2) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { share: p, low: Math.max(0, middle - half), high: Math.min(1, middle + half) };
}
/**
 * Compares two people's answers to the same tasks. κ is 0 when they agree as often as two people who guess with the same
 * preferences, and 1 when they always agree. Its margin is the margin of the share, on the scale of κ.
 */
export function agreed(pairs: [string, string][]): Agreed | null {
  const n = pairs.length;
  if (!n) return null;
  const a = new Map<string, number>(),
    b = new Map<string, number>();
  let same = 0;
  for (const [x, y] of pairs) {
    a.set(x, (a.get(x) ?? 0) + 1);
    b.set(y, (b.get(y) ?? 0) + 1);
    if (x === y) same++;
  }
  // Whole numbers, so that "always the same answer" is exactly n².
  let chance = 0;
  for (const [x, count] of a) chance += count * (b.get(x) ?? 0);
  const share = wilson(same, n),
    by = chance / n ** 2,
    beyond = (p: number) => (p - by) / (1 - by);
  return {
    tasks: n,
    same,
    share,
    kappa: chance === n ** 2 ? null : { share: beyond(share.share), low: beyond(share.low), high: beyond(share.high) },
  };
}
