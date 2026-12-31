import { required } from "../src/required.ts";
// Makes the prints of what a person annotated, and compares them when a file has changed. The page does it because a
// browser can decode every image, recording and video that it can show. src/prints.ts has the part that needs no screen.
import type { Detail } from "../src/api";
import type { Field, Region, Said, Task } from "../src/jobs";
import {
  CELLS,
  DOTS,
  keyOf,
  lookApart,
  lookOf,
  partsOf,
  soundApart,
  soundOf,
  timesIn,
  type Difference,
  type Part,
  type Print,
} from "../src/prints";
import { ask } from "./connection";
import { clock } from "./engine";
import { decode, fileOf, headOf, soundIn } from "./media";

const pause = () => new Promise<void>((done) => setTimeout(done));
const WHOLE: Region = { x: 0, y: 0, width: 1, height: 1 };
/** How much shorter or longer a file may be when it is only saved again. Compressed sounds are filled up at the end. */
const LENGTH = 0.3;

const square = required(document.createElement("canvas").getContext("2d", { willReadFrequently: true }));
/** How a region of a picture looks. */
function look(from: HTMLVideoElement | HTMLImageElement, region: Region, cells: number): string {
  const video = from instanceof HTMLVideoElement,
    [w, h] = video ? [from.videoWidth, from.videoHeight] : [from.naturalWidth || 512, from.naturalHeight || 512],
    side = cells * DOTS;
  if (square.canvas.width !== side) square.canvas.width = square.canvas.height = side;
  square.imageSmoothingQuality = "high";
  square.fillStyle = "#fff"; // behind a picture that is transparent
  square.fillRect(0, 0, side, side);
  square.drawImage(from, region.x * w, region.y * h, region.width * w, region.height * h, 0, 0, side, side);
  return lookOf(square.getImageData(0, 0, side, side).data, cells);
}

/** Goes to places in a video that nobody sees, so that the one on the screen stays where it is. */
class Eye {
  /** WebKit forgets a video that is on no page and that only its own events would lead back to. */
  static readonly #open = new Set<HTMLVideoElement>();
  readonly #video = document.createElement("video");
  seconds = 0;
  static async open(url: string) {
    const eye = new Eye(),
      v = eye.#video;
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.src = url;
    Eye.#open.add(v);
    try {
      const late = new Promise<never>((_, fail) => setTimeout(fail, 30_000, new Error("the video does not come")));
      eye.seconds = await Promise.race([headOf(v), late]);
    } catch (e) {
      eye.close();
      throw e;
    }
    return eye;
  }
  async at(time: number, region: Region) {
    const v = this.#video;
    const go = async () => {
      const there = new Promise<boolean>((done) => {
        v.addEventListener("seeked", () => done(true), { once: true });
        setTimeout(done, 10_000, false);
      });
      v.currentTime = time;
      return (await there) && v.readyState >= v.HAVE_CURRENT_DATA;
    };
    if (!(await go())) {
      // A phone may load no picture before a video plays. One without its sound may play by itself.
      await v.play().catch(() => {});
      v.pause();
      if (!(await go())) throw new Error("the video shows no picture");
    }
    return look(v, region, CELLS.video);
  }
  close() {
    Eye.#open.delete(this.#video);
    this.#video.removeAttribute("src");
    this.#video.load();
  }
}

/** Reads the files of a task for as long as something is done with them. */
class Reader {
  readonly #d: Detail;
  readonly #eyes = new Map<number, Promise<Eye>>();
  readonly #images = new Map<number, Promise<HTMLImageElement>>();
  constructor(d: Detail) {
    this.#d = d;
  }
  #type = (n: number) => required(required(this.#d.task).media)[n].type;
  #once<T>(all: Map<number, Promise<T>>, n: number, make: (url: string) => Promise<T>) {
    let known = all.get(n);
    if (!known) all.set(n, (known = fileOf(this.#d, n).then((f) => make(f.url))));
    return known;
  }
  image = (n: number) =>
    this.#once(this.#images, n, async (url) => {
      const i = new Image();
      i.src = url;
      await i.decode();
      return i;
    });
  eye = (n: number) => this.#once(this.#eyes, n, Eye.open);
  /** Null when there is none. Undefined when nobody can tell, as when a video is too large to be read here. */
  async sound(n: number): Promise<AudioBuffer | null | undefined> {
    const file = await fileOf(this.#d, n);
    if (this.#type(n) === "audio") return (await decode(file)) ?? undefined;
    const alone = await soundIn(file).catch(() => undefined);
    if (alone === null) return null;
    const from = alone ?? (await file.whole?.(new AbortController().signal).catch(() => undefined));
    return (from && (await decode(from))) ?? undefined;
  }
  /** Prints a part. With `like`, in the same way as an earlier print of it. */
  async print(part: Part, like?: Print): Promise<Print> {
    const { media: n, region = WHOLE } = part,
      out: Print = { ...part, sum: this.#d.files[n] };
    if (this.#type(n) === "patch" || this.#type(n) === "scene" || this.#type(n) === "resource") return out;
    if (this.#type(n) === "image")
      return { ...out, looks: [{ at: 0, look: look(await this.image(n), region, CELLS.image) }] };
    if (this.#type(n) === "video") {
      const eye = await this.eye(n),
        times = like?.looks?.map((l) => l.at) ?? timesIn(part.from ?? 0, Math.min(part.to ?? Infinity, eye.seconds));
      out.long = eye.seconds;
      out.looks = [];
      for (const at of times) if (at <= eye.seconds) out.looks.push({ at, look: await eye.at(at, region) });
    }
    const sound = await this.sound(n);
    if (sound === null) out.sound = "";
    if (sound) {
      out.long ??= sound.duration;
      const channels = Array.from({ length: sound.numberOfChannels }, (_, c) => sound.getChannelData(c));
      out.sound = await soundOf(channels, sound.sampleRate, part.from ?? 0, part.to ?? like?.long ?? out.long, pause);
    }
    return out;
  }
  async compare(part: Part, old: Print): Promise<Difference> {
    const now = await this.print(part, old),
      [from, to] = [old.from ?? 0, old.to ?? old.long ?? 0],
      out: Difference = {
        looks: [],
        sound: [],
        ...(old.long !== undefined && now.long !== undefined && now.long < to - LENGTH && { gone: true }),
        ...(old.to === undefined &&
          old.long !== undefined &&
          required(now.long) > old.long + LENGTH && { longer: true }),
      };
    for (const [i, before] of (old.looks ?? []).entries()) {
      const after = now.looks?.[i];
      let where = after && lookApart(before.look, after.look);
      // A picture that begins a moment earlier or later than before is still the same one.
      if (where && this.#type(part.media) === "video")
        for (const by of [-0.02, 0.02]) {
          const eye = await this.eye(part.media);
          where &&= lookApart(before.look, await eye.at(Math.max(0, before.at + by), part.region ?? WHOLE));
        }
      if (where) out.looks.push({ at: before.at, where });
    }
    if (old.sound !== undefined && now.sound !== undefined && old.sound !== now.sound) {
      const end = now.long === undefined ? to : Math.min(to, Math.max(from, now.long - 0.1));
      if (!old.sound || !now.sound) out.sound.push({ from, to });
      else out.sound = soundApart(old.sound, now.sound, from, to).filter((s) => s.from < end);
    }
    return out;
  }
  close() {
    for (const e of this.#eyes.values()) e.then((e) => e.close()).catch(() => {});
  }
}

/** One after the other, so that the page stays quick. */
let last: Promise<unknown> = Promise.resolve();
function queue<T>(work: () => Promise<T>): Promise<T> {
  const next = last.then(pause).then(work);
  last = next.catch(() => {});
  return next;
}

const printed = new Set<string>();
/** Prints what a saved annotation is about, once. When it fails, only the comments on a later change are missing. */
export async function print(d: Detail, fields: Field[], said: Said & { save: string }) {
  if (!d.task?.media?.length || printed.has(said.save)) return;
  printed.add(said.save);
  await queue(async () => {
    const r = new Reader(d),
      parts: Print[] = [];
    try {
      for (const p of partsOf(fields, required(d.task), said)) {
        parts.push(await r.print(p));
        await pause();
      }
    } finally {
      r.close();
    }
    if (parts.length) await ask("POST", `jobs/${encodeURIComponent(d.job)}/prints/${said.save}`, { parts });
  }).catch((e) => {
    printed.delete(said.save);
    throw e;
  });
}

/** What became of one part since the person annotated it. */
export interface Comment {
  /** The section, as `keyOf` names it. */
  key: string;
  /** Such as "Section 2". */
  who: string;
  /** What is different, in words. Empty when nothing was found. Null when it could not be compared. */
  what: string[] | null;
}
const list = (all: string[]) => (all.length < 2 ? all.join() : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);
const few = (all: string[]) =>
  all.length > 3 ? `${all.slice(0, 3).join(", ")} and ${all.length - 3} more` : list(all);
/** Where in a picture something is, in words. */
export function place(r: Region): string {
  if (r.width * r.height > 0.5) return "nearly everywhere";
  const third = (from: number, size: number) => Math.min(2, Math.floor((from + size / 2) * 3)),
    y = ["top", "middle", "bottom"][third(r.y, r.height)],
    x = ["left", "middle", "right"][third(r.x, r.width)];
  return x === y ? "in the middle" : x === "middle" ? `at the ${y}` : y === "middle" ? `at the ${x}` : `at the ${y} ${x}`; // prettier-ignore
}
const around = (all: Region[]): Region => {
  const x = Math.min(...all.map((r) => r.x)),
    y = Math.min(...all.map((r) => r.y));
  return {
    x,
    y,
    width: Math.max(...all.map((r) => r.x + r.width)) - x,
    height: Math.max(...all.map((r) => r.y + r.height)) - y,
  };
};
export function words(
  type: "image" | "audio" | "video" | "scene" | "patch" | "resource",
  part: Part,
  d: Difference,
): string[] {
  const out: string[] = [];
  if (d.gone) out.push(part.section ? "the file ends before it does" : "it is shorter now");
  if (d.longer) out.push("it is longer now");
  if (d.looks.length) {
    const when = type === "video" ? ` at ${few(d.looks.map((l) => clock(l.at, 0.1)))}` : "",
      what = part.region ? "its region" : type === "video" ? "the picture" : "it";
    out.push(`${what} looks different ${place(around(d.looks.map((l) => l.where)))}${when}`);
  }
  if (d.sound.length)
    out.push(`the sound is different from ${few(d.sound.map((s) => `${clock(s.from, 0.1)} to ${clock(s.to, 0.1)}`))}`);
  return out;
}

const NAMES = {
  patch: "patch",
  image: "image",
  audio: "recording",
  video: "video",
  scene: "3D scene",
  resource: "scene resource",
};
/** Compares everything that an annotation was about with the files as they are now. */
export const compare = (d: Detail, before: { task: Task; files: string[]; save: string }): Promise<Comment[]> =>
  queue(async () => {
    const { parts } = await ask<{ parts: Print[] | null }>(
        "GET",
        `jobs/${encodeURIComponent(d.job)}/prints/${before.save}`,
      ),
      r = new Reader(d),
      out: Comment[] = [],
      now = required(d.task).media ?? [];
    try {
      for (const old of parts ?? []) {
        const was = required(before.task.media)[old.media],
          same = now.findIndex((m) => m.file === was.file && m.type === was.type),
          n = same < 0 && now[old.media]?.type === was.type ? old.media : same;
        // One that is gone is in the list of changes already.
        if (n < 0 || d.files[n] === old.sum) continue;
        const several = now.filter((m) => m.type === was.type).length > 1,
          part = { ...old, media: n },
          who = old.section
            ? `Section ${old.section} (${clock(required(old.from), 0.1)} to ${clock(required(old.to), 0.1)})`
            : `The ${NAMES[was.type]}${several ? ` “${was.file}”` : ""}`;
        const what = await r.compare(part, old).then(
          (found) => words(was.type, part, found),
          () => null,
        );
        out.push({ key: keyOf(old), who, what });
      }
    } finally {
      r.close();
    }
    return out;
  });
/** The comments as sentences. Those without a difference share one. */
export function sentences(all: Comment[]): string[] {
  const same = all.filter((c) => c.what && !c.what.length),
    lower = (s: string) => (s.startsWith("Section") ? s : s[0].toLowerCase() + s.slice(1));
  return [
    ...all.flatMap((c) => (c.what?.length ? [`${c.who}: ${c.what.join(", and ")}`] : [])),
    ...all.flatMap((c) => (c.what ? [] : [`${c.who} could not be compared`])),
    ...(same.length ? [`No difference was found in ${few(same.map((c) => lower(c.who)))}`] : []),
  ];
}
