// Where a person was in each recording: what was on the screen and where the marker stood. It belongs to the content of
// the file, so the same recording in another task opens there too, and a replaced one does not.
export interface Place {
  /** Seconds. They mean the same in a window of any width. */
  from: number;
  to: number;
  at: number;
}
type Kept = Place & { made: number };
const KEY = "places",
  /** Enough for a long time. The oldest ones go first. */
  MOST = 200;

function all(): Record<string, Kept> {
  try {
    const got: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return got && typeof got === "object" && !Array.isArray(got) ? (got as Record<string, Kept>) : {};
  } catch {
    return {}; // it is damaged, or the browser keeps nothing
  }
}
/** Nothing when the person was not here yet, or when what is kept makes no sense for this recording. */
export function placeOf(sum: string, seconds: number): Place | undefined {
  const kept = all(),
    p = Object.hasOwn(kept, sum) ? kept[sum] : undefined;
  if (!p || ![p.from, p.to, p.at].every(Number.isFinite) || p.from < 0 || p.to <= p.from || p.from >= seconds) return;
  // Another browser can find a slightly different length in the same file.
  return { from: p.from, to: Math.min(p.to, seconds), at: Math.max(0, Math.min(p.at, seconds)) };
}
export function keepPlace(sum: string, { from, to, at }: Place) {
  const kept = Object.entries({ ...all(), [sum]: { from, to, at, made: Date.now() } }).sort(
    ([, a], [, b]) => (b?.made ?? 0) - (a?.made ?? 0),
  );
  const text = JSON.stringify(Object.fromEntries(kept.slice(0, MOST)));
  try {
    localStorage.setItem(KEY, text);
  } catch {
    // It is full or locked. The page works without.
  }
  // The Mac app keeps it as well, because its web view forgets everything when it quits.
  (
    globalThis as { webkit?: { messageHandlers?: Record<string, { postMessage(text: string): void }> } }
  ).webkit?.messageHandlers?.places?.postMessage(text);
}

export const LOOKS = ["exact", "smooth", "bars"] as const;
export interface Taste {
  look: (typeof LOOKS)[number];
  notes: boolean;
}
/** How this person likes waveforms, for all recordings. */
export function taste(): Taste {
  try {
    const got = JSON.parse(localStorage.getItem("waveform") ?? "null") as Partial<Taste> | null;
    return { look: LOOKS.find((l) => l === got?.look) ?? "exact", notes: got?.notes !== false };
  } catch {
    return { look: "exact", notes: true };
  }
}
export function keepTaste(t: Taste) {
  try {
    localStorage.setItem("waveform", JSON.stringify(t));
  } catch {
    // As above.
  }
}
