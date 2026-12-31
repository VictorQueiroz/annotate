// Fingerprints of what a person annotated: a part of a recording, a region of a picture, or a whole file. When the file
// changes, they tell which parts are different now. Images, recordings and videos all use this, and nothing here knows of
// a screen: page/prints.ts brings the pixels and the samples.
import { recording, type Field, type Region, type Said, type Section, type Task } from "./jobs.ts";

/** What a person judged. Without a time and a region, it is the whole file. */
export interface Part {
  /** Which of the task's media, counted from 0. */
  media: number;
  /** The question whose section it is, and which one, counted from 1. */
  field?: string;
  section?: number;
  from?: number;
  to?: number;
  region?: Region;
}
export interface Print extends Part {
  /** The SHA-256 of the file. */
  sum: string;
  /** How its picture looks. An image has one, and a video some at different times. */
  looks?: { at: number; look: string }[];
  /** How loud its sound is, low to high. Empty when it has none, and left out when that is not known. */
  sound?: string;
  /** How long the whole recording or video was, in seconds. */
  long?: number;
}
/** What is different in a part. Times are in seconds of the file. */
export interface Difference {
  looks: { at: number; where: Region }[];
  sound: { from: number; to: number }[];
  /** The file ends before the part does. */
  gone?: boolean;
  /** All of a file was judged, and it is longer now. */
  longer?: boolean;
}
/** How many parts of one annotation are kept. */
export const MOST_PARTS = 1000;

/** Everything in a task's files that an annotation is about. */
export function partsOf(fields: Field[], task: Task, said: Said): Part[] {
  const about = new Set<number>(),
    out: Part[] = [];
  for (const f of fields) {
    const all = f.type === "sections" ? ((said.values[f.key] ?? []) as Section[]) : [];
    if (all.length) about.add(recording(f, task));
    for (const [n, { from, to, region }] of all.entries())
      out.push({ media: recording(f, task), field: f.key, section: n + 1, from, to, ...(region && { region }) });
  }
  // Somebody who marks nothing has judged all of it.
  task.media?.forEach((_, media) => about.has(media) || out.push({ media }));
  return out.slice(0, MOST_PARTS);
}
/** Tells a part apart from others. One that was moved is another one. */
export const keyOf = (p: Omit<Part, "media" | "section">) =>
  JSON.stringify([p.field, p.from, p.to, p.region && [p.region.x, p.region.y, p.region.width, p.region.height]]);

const text = (data: Uint8Array) => {
  let out = "";
  for (let at = 0; at < data.length; at += 4096) out += String.fromCharCode(...data.subarray(at, at + 4096));
  return btoa(out);
};
const data = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** The cells along each side of a picture. Videos have fewer, because they have more pictures. */
export const CELLS = { image: 32, video: 16 };
/** The pixels along each side of a cell, in the square picture that `lookOf` takes. */
export const DOTS = 16;
/** Out of 255. Saving a picture again, also much smaller, changes the mean of a cell by less. */
const APART = 12,
  /** A copy can be a little lighter or tinted all over, because programs disagree on the colours of a video. */
  CAST = 16;
/** What most of the cells have in common. */
function castOf(a: Uint8Array, b: Uint8Array): number {
  const all = a.map((v, i) => 128 + Math.max(-128, Math.min(127, b[i]! - v))).sort();
  return Math.max(-CAST, Math.min(CAST, all[all.length >> 1]! - 128));
}

/** The mean brightness of each cell, and its colour in cells twice as large. `rgba` is a square picture. */
export function lookOf(rgba: Uint8ClampedArray | Uint8Array, cells: number): string {
  const side = cells * DOTS,
    half = cells / 2,
    light = new Float64Array(cells * cells),
    blue = new Float64Array(half * half),
    red = new Float64Array(half * half);
  for (let y = 0, i = 0; y < side; y++)
    for (let x = 0; x < side; x++, i += 4) {
      const [r, g, b] = [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!],
        l = 0.299 * r + 0.587 * g + 0.114 * b,
        large = Math.floor(y / DOTS / 2) * half + Math.floor(x / DOTS / 2);
      light[Math.floor(y / DOTS) * cells + Math.floor(x / DOTS)]! += l;
      blue[large]! += (b - l) * 0.564;
      red[large]! += (r - l) * 0.713;
    }
  const mean = (all: Float64Array, n: number, zero: number) => [...all].map((v) => Math.round(v / n + zero));
  const dots = DOTS * DOTS;
  return text(new Uint8Array([...mean(light, dots, 0), ...mean(blue, dots * 4, 128), ...mean(red, dots * 4, 128)]));
}
/** The part of the picture where two looks differ, or null. */
export function lookApart(before: string, now: string): Region | null {
  const a = data(before),
    b = data(now),
    cells = Math.round(Math.sqrt(a.length / 1.5)),
    half = cells / 2;
  if (a.length !== b.length) return { x: 0, y: 0, width: 1, height: 1 };
  const small = cells * cells,
    cast = [
      [0, small],
      [small, small + half * half],
      [small + half * half, a.length],
    ].map(([from, to]) => castOf(a.subarray(from, to), b.subarray(from, to)));
  let [left, top, right, bottom] = [1, 1, 0, 0];
  for (let i = 0; i < a.length; i++) {
    const kind = i < small ? 0 : i < small + half * half ? 1 : 2;
    if (Math.abs(b[i]! - a[i]! - cast[kind]!) <= APART) continue;
    const across = kind ? half : cells,
      n = kind ? (i - small) % (half * half) : i,
      [x, y] = [n % across, Math.floor(n / across)];
    left = Math.min(left, x / across);
    top = Math.min(top, y / across);
    right = Math.max(right, (x + 1) / across);
    bottom = Math.max(bottom, (y + 1) / across);
  }
  return right ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}
/** The times of the pictures that stand for a part of a video. None is at its very edge, where rounding could miss it. */
export function timesIn(from: number, to: number): number[] {
  const n = Math.max(3, Math.min(10, Math.ceil((to - from) * 2)));
  return Array.from({ length: n }, (_, i) => from + ((i + 0.5) / n) * (to - from));
}

const BANDS = 4,
  /** Hertz. Between the bands. */
  EDGES = [300, 1000, 3000],
  /** Half decibels above `LOWEST`. Compressing a sound again changes less. */
  LOUDER = 14,
  LOWEST = -90,
  /** What is quieter than this is silence. */
  SILENCE = 60;
const stepOf = (from: number, to: number) => Math.max(0.1, (to - from) / 1024);

/** How loud each band is over time. It lets others work in between. */
export async function soundOf(
  channels: Float32Array[],
  rate: number,
  from: number,
  to: number,
  pause: () => Promise<void>,
): Promise<string> {
  // prettier-ignore
  const step = stepOf(from, to),
    steps = Math.max(1, Math.round((to - from) / step)),
    out = new Uint8Array(steps * BANDS),
    length = channels[0]?.length ?? 0,
    part = EDGES.map((f) => 1 - Math.exp((-2 * Math.PI * f) / rate)),
    low = EDGES.map(() => 0);
  let work = 0;
  for (let n = 0; n < steps; n++) {
    const first = Math.round((from + n * step) * rate),
      last = Math.min(length, Math.round((from + (n + 1) * step) * rate)),
      sum = [0, 0, 0, 0];
    for (let i = first; i < last; i++) {
      let v = 0;
      for (const c of channels) v += c[i]!;
      v /= channels.length;
      let under = 0;
      for (let b = 0; b < EDGES.length; b++) {
        low[b]! += part[b]! * (v - low[b]!);
        sum[b]! += (low[b]! - under) ** 2;
        under = low[b]!;
      }
      sum[3]! += (v - under) ** 2;
    }
    for (let b = 0; b < BANDS; b++) {
      const loud = 10 * Math.log10(sum[b]! / Math.max(1, last - first) + 1e-12);
      out[n * BANDS + b] = Math.max(0, Math.min(255, Math.round((loud - LOWEST) * 2)));
    }
    if ((work += last - first) > 1 << 17) {
      work = 0;
      await pause();
    }
  }
  return text(out);
}
/** The times at which two sounds of the same part differ. */
export function soundApart(before: string, now: string, from: number, to: number): { from: number; to: number }[] {
  const a = data(before),
    b = data(now),
    step = stepOf(from, to),
    steps = Math.max(a.length, b.length) / BANDS,
    out: { from: number; to: number }[] = [];
  const at = (all: Uint8Array, n: number, band: number) =>
    Math.max(SILENCE, all[Math.max(0, Math.min(all.length / BANDS - 1, n)) * BANDS + band] ?? 0);
  // A compressed sound can begin a few hundredths of a second later, so the moments before and after count as well.
  const apart = (x: Uint8Array, y: Uint8Array, n: number, band: number) => {
    const near = [n - 1, n, n + 1].map((m) => at(y, m, band)),
      v = at(x, n, band);
    return v > Math.max(...near) + LOUDER || v < Math.min(...near) - LOUDER;
  };
  for (let n = 0; n < steps; n++) {
    let differs = false;
    for (let band = 0; band < BANDS; band++) differs ||= apart(a, b, n, band) || apart(b, a, n, band);
    if (!differs) continue;
    const [start, end] = [from + n * step, Math.min(to, from + (n + 1) * step)],
      last = out.at(-1);
    if (last && start - last.to < 2 * step) last.to = end;
    else out.push({ from: start, to: end });
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** Checks what a client sends for an annotation. `parts` is what the annotation is about, and `files` the hashes it was for. */
export function acceptPrints(raw: unknown, parts: Part[], files: string[]): Print[] {
  const known = new Map(parts.map((p) => [`${p.media} ${p.section ?? 0} ${keyOf(p)}`, p])),
    given = isObject(raw) ? raw.parts : undefined,
    coded = (v: unknown, most: number): v is string =>
      typeof v === "string" && v.length <= most && /^[A-Za-z0-9+/]*=*$/.test(v);
  if (!Array.isArray(given) || given.length > MOST_PARTS) throw new Error("there are no parts");
  return given.map((g: Print) => {
    const part = isObject(g) && known.get(`${g.media} ${g.section ?? 0} ${keyOf(g)}`);
    if (!part) throw new Error("this part is not in the annotation");
    if (g.sum !== files[part.media]) throw new Error("this is not the file that was annotated");
    if (g.sound !== undefined && !coded(g.sound, 8192)) throw new Error("the sound has the wrong form");
    if (g.looks !== undefined && !(Array.isArray(g.looks) && g.looks.length <= 10 && g.looks.every((l) => isObject(l) && Number.isFinite(l.at) && coded(l.look, 4096)))) throw new Error("the looks have the wrong form"); // prettier-ignore
    if (g.long !== undefined && !(Number.isFinite(g.long) && g.long > 0))
      throw new Error("the length has the wrong form");
    return {
      ...part,
      sum: g.sum,
      ...(g.long !== undefined && { long: g.long }),
      ...(g.looks && { looks: g.looks.map(({ at, look }) => ({ at, look })) }),
      ...(g.sound !== undefined && { sound: g.sound }),
    };
  });
}
