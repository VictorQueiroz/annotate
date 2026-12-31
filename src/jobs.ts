import { required } from "./required.ts";
// What a job is, and what counts as an annotation. The page and the backend share this file.
export interface Option {
  value: string;
  label: string;
  badge?: string;
  /** The person writes their own text for this option. */
  write?: boolean;
  /** Allows an annotation although the clip was not played. */
  noClip?: boolean;
}
export interface Field {
  key: string;
  ask: string;
  /**
   * "choice" takes one option. "flags" takes any number, also none. "text" is written by the person. "files" takes images
   * and recordings that the person adds. "sections" takes parts of recordings, videos or scenes.
   */
  type: "choice" | "flags" | "text" | "files" | "sections";
  /** The options every task has. Only for "choice" and "flags". */
  options?: Option[];
  /** Allows an empty "text", and no "files" or "sections". */
  optional?: boolean;
  /** The questions about each section. Any type but "sections". */
  fields?: Field[];
  /**
   * Which of the task's media the sections are parts of, counted from 0. Without it, the first recording, or the first
   * video, then the first scene, then the first patch. With `regions`, always the first video.
   */
  media?: number;
  /** Lets the person select a region of the picture for a section of a video. They can also leave it out. */
  regions?: boolean;
}
export interface Media {
  type: "image" | "audio" | "video" | "scene" | "patch" | "resource";
  /** A file in the job's folder, such as "media/a.jpg". */
  file: string;
  /** What the file shows, for people who cannot see it. */
  alt?: string;
  /** The SHA-256 of the file the task was made for. With another file in its place, nobody can annotate the task. */
  sha256?: string;
}
/**
 * How a task stands to another one of the same job. "after": the other one has to be annotated first. "part": this one is
 * a part of the other one. "related": anything else, in the words of `as`.
 */
export interface Relation {
  kind: "after" | "part" | "related";
  task: string;
  as?: string;
}
/** A group of tasks. The order of the categories is the order of the work. */
export interface Category {
  /** Without a slash. A task names a sub-category by its path, such as "speech/turns". */
  id: string;
  title: string;
  intro?: string;
  categories?: Category[];
}
/** One thing that a person has to annotate. What the person makes of it is an `Annotation`. */
export interface Task {
  id: string;
  /** The path of one of the job's categories. */
  category?: string;
  relations?: Relation[];
  /** Why nobody has to annotate it any more. Its annotations are kept, and count again without this. */
  disabled?: string;
  title?: string;
  note?: string;
  text?: { words: string; marked?: boolean; who?: string }[];
  media?: Media[];
  video?: { youtube: string; clip: [number, number] };
  /** Options only this task has, by question. They come before the question's own options. */
  options?: Record<string, Option[]>;
}
export interface Job {
  id: string;
  title: string;
  intro?: string;
  /** What kind of data the annotations are, such as "observer" or "self-report". Each annotation carries it. */
  source?: string;
  fields: Field[];
  categories?: Category[];
  /** Left out when each task is a file of its own, `tasks/<id>.json`. That is the form for very large jobs. */
  tasks?: Task[];
}
/** All categories with their paths, each one before its sub-categories. */
export const flat = (all: Category[] = [], above = ""): (Category & { path: string })[] =>
  all.flatMap((c) => [{ ...c, path: above + c.id }, ...flat(c.categories, `${above}${c.id}/`)]);
/**
 * Brings a job from before version 0.3 into today's form. Its tasks were called "items" then. The files stay as they are.
 */
export function modern(raw: unknown): unknown {
  if (!isObject(raw) || !("items" in raw) || "tasks" in raw) return raw;
  const { items, ...rest } = raw;
  return { ...rest, tasks: items };
}
/** The same for an annotation, a label or a pick of an audit, which named the task "item". */
export function modernPart<T>(raw: T): T {
  if (!isObject(raw) || !("item" in raw) || "task" in raw) return raw;
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k === "item" ? "task" : k, v])) as T;
}

/** An image or a recording that a person added to an annotation. */
export interface Attached {
  /** The path in the job's folder. It holds the hash of the content. */
  file: string;
  type: "image" | "audio";
  /** What the file was called on the person's device. */
  name: string;
}
/** What a person says about something: the whole task, or one section of a recording or a video. */
export interface Said {
  values: Record<string, Value>;
  /** The person's own text for an option with "write". */
  written: Record<string, string>;
}
/** A rectangle of a picture. All four are parts of its width or height, from 0 to 1, from the top left corner. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}
export const rigKinds = ["joint", "bone", "trajectory", "contact", "weights", "limit"] as const;
export interface RigTarget {
  /** glTF node indices, independent of display names and per-skin slots. */
  node: number;
  parent: number;
  name: string;
  kind: (typeof rigKinds)[number];
  /** One pose or 17 evenly spaced world transforms: three basis vectors and translation. */
  samples: number[][];
}
/** A part of a recording, video or 3D motion, in seconds from its start. Patch sections use zero-based, half-open line offsets. */
export interface Section extends Said {
  from: number;
  to: number;
  /** The part of the picture that it is about. Without one, all of it. */
  region?: Region;
  /** An empty object name means the whole scene. Clip -1 is the static pose. */
  target?: { object: string; clip: number; yaw: number; pitch: number; zoom: number; rig?: RigTarget };
}
export type Value = string | string[] | Attached[] | Section[];
export interface Annotation extends Said {
  plays: number;
  seconds: number;
}
/** One saved annotation. Each has its own file. An annotator's latest one for the same material counts. */
export interface Saved extends Annotation {
  save: string;
  job: string;
  task: string;
  material: string;
  source?: string;
  annotator: string;
  at: string;
  /** Proves that nobody changed the file later. Annotations from before version 0.3 have none. */
  seal?: string;
}
/** All that a person saw when they annotated. `material` is its hash. */
export interface Seen {
  source?: string;
  intro?: string;
  fields: Field[];
  task: Task;
  /** The hashes of the task's media. */
  files: string[];
}
export const LONGEST = 10_000;
const MOST = 10_000;
export const optionsOf = (field: Field, task: Task) => [...(task.options?.[field.key] ?? []), ...(field.options ?? [])];

/** The options a person took. */
export const taken = (v: Value | undefined): string[] =>
  typeof v === "string" ? [v] : (v ?? []).filter((x) => typeof x === "string");
/** The recording or the video that a question about sections is about. */
export function recording(f: Field, task: Task): number {
  const first = (type: Media["type"]) => task.media?.findIndex((m) => m.type === type) ?? -1,
    sound = f.regions ? -1 : first("audio");
  return (
    f.media ??
    (sound >= 0
      ? sound
      : first("video") >= 0 || f.regions
        ? first("video")
        : first("scene") >= 0
          ? first("scene")
          : first("patch"))
  );
}
/** The options of a question about a section are the question's own. A task can only add some to its own questions. */
const plain: Task = { id: "" };

function lacks(fields: Field[], task: Task, a: Said): string | null {
  for (const f of fields) {
    const v = a.values[f.key];
    if (f.type === "text" && !f.optional && !String(v ?? "").trim()) return "Write your text";
    if (f.type === "files" && !f.optional && !v?.length) return "Add a file";
    if (f.type === "sections") {
      const all = (v ?? []) as Section[];
      if (!f.optional && !all.length) return "Mark a section";
      for (const [n, s] of all.entries()) {
        const why = lacks(f.fields ?? [], plain, s);
        if (why) return `Section ${n + 1}: ${why.toLowerCase()}`;
      }
    }
    if (f.type !== "choice") continue;
    const option = optionsOf(f, task).find((o) => o.value === v);
    if (!option) return "Choose an answer";
    if (option.write && !a.written[f.key]?.trim()) return "Write your text";
  }
  return null;
}
/** Says what is still missing, or null when the annotation can be saved. */
export function missing(job: Pick<Job, "fields">, task: Task, a: Annotation): string | null {
  const noClip = job.fields.some((f) => {
    const mine = taken(a.values[f.key]);
    return optionsOf(f, task).some((o) => o.noClip && mine.includes(o.value));
  });
  if (task.video && !a.plays && !noClip) return "Play the clip first";
  return lacks(job.fields, task, a);
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function regionOf(key: string, raw: unknown): Region {
  const { x, y, width, height } = (isObject(raw) ? raw : {}) as Partial<Region>,
    all = [x, y, width, height] as number[],
    inside = (from: number, size: number) => from >= 0 && size > 0 && from + size <= 1 + 1e-6;
  if (!all.every(Number.isFinite) || !inside(required(x), required(width)) || !inside(required(y), required(height)))
    throw new Error(`${key} has a region that is not in the picture`);
  // A millionth is finer than one pixel of any video.
  const [a, b, c, d] = all.map((v) => +v.toFixed(6)) as [number, number, number, number];
  if (!c || !d) throw new Error(`${key} has a region without a size`);
  return { x: a, y: b, width: c, height: d };
}
function sceneTarget(raw: Section["target"], interval: boolean) {
  if (
    !raw ||
    typeof raw.object !== "string" ||
    raw.object.length > 512 ||
    !Number.isSafeInteger(raw.clip) ||
    raw.clip < -1 ||
    ![raw.yaw, raw.pitch, raw.zoom].every(Number.isFinite) ||
    raw.zoom < 0.1 ||
    raw.zoom > 20 ||
    Math.abs(raw.pitch) > Math.PI / 2 ||
    Math.abs(raw.yaw) > Math.PI * 2
  )
    throw new Error("Invalid 3D target");
  const { object, clip, yaw, pitch, zoom } = raw;
  const target = { object, clip, yaw, pitch, zoom };
  if (raw.rig === undefined) return target;
  if (object !== "" || !isObject(raw.rig)) throw Error("Invalid rig target");
  const { node, parent, name, kind, samples } = raw.rig;
  if (
    !Number.isSafeInteger(node) ||
    node < 0 ||
    !Number.isSafeInteger(parent) ||
    parent < -1 ||
    parent === node ||
    typeof name !== "string" ||
    name.length > 512 ||
    !rigKinds.includes(kind) ||
    (kind === "bone" && parent < 0) ||
    !Array.isArray(samples) ||
    samples.length !== (interval ? 17 : 1) ||
    samples.some((matrix) => !Array.isArray(matrix) || matrix.length !== 12 || !matrix.every(Number.isFinite))
  )
    throw Error("Invalid rig target");
  return { ...target, rig: { node, parent, name, kind, samples: samples.map((row) => [...row]) } };
}
/** Checks what a person said about something. Returns it with only the known fields, or throws. */
function said(fields: Field[], task: Task, raw: unknown): Said {
  const a = (isObject(raw) ? raw : {}) as Partial<Said>,
    out: Said = { values: {}, written: {} };
  const text = (key: string, v: string) => {
    if (v.length > LONGEST) throw new Error(`${key} is longer than ${LONGEST} characters`);
    return v.trim();
  };
  for (const f of fields) {
    const known = optionsOf(f, task),
      many = f.type !== "choice" && f.type !== "text",
      given: unknown = a.values?.[f.key] ?? (many ? [] : "");
    if (many ? !Array.isArray(given) : typeof given !== "string") throw new Error(`${f.key} has the wrong form`);
    const entries: unknown[] = Array.isArray(given) ? given : [];
    if (many && entries.length > MOST) throw new Error(`${f.key} has more than ${MOST} entries`);
    if (f.type === "text") out.values[f.key] = text(f.key, given as string);
    else if (f.type === "files")
      out.values[f.key] = entries.map((x) => {
        const { file, type, name } = (isObject(x) ? x : {}) as Partial<Attached>;
        if (typeof file !== "string" || typeof name !== "string" || (type !== "image" && type !== "audio"))
          throw new Error(`${f.key} has a file in the wrong form`);
        return { file, type, name: name.slice(0, 200) };
      });
    else if (f.type === "sections")
      out.values[f.key] = entries
        .map((x) => {
          const { from, to, region, target } = (isObject(x) ? x : {}) as Partial<Section>;
          const scene = task.media?.[recording(f, task)]?.type === "scene";
          if (
            task.media?.[recording(f, task)]?.type === "patch" &&
            (!Number.isSafeInteger(from) || !Number.isSafeInteger(to))
          )
            throw new Error("Patch sections need integer line boundaries");
          if (scene && target?.clip === -1 && to !== 0) throw new Error("The static pose must be at zero");
          if (target !== undefined && !scene) throw new Error("Only scenes can have a 3D target");
          if (
            typeof from !== "number" ||
            typeof to !== "number" ||
            !Number.isFinite(from) ||
            !Number.isFinite(to) ||
            from < 0 ||
            from > to ||
            (!scene && from >= to)
          )
            throw new Error(`${f.key} has a section without a start before its end`);
          // Microseconds are finer than one sample of any recording.
          return {
            from: +from.toFixed(6),
            to: +to.toFixed(6),
            ...(scene && { target: sceneTarget(target, +to.toFixed(6) > +from.toFixed(6)) }),
            ...(f.regions && region != null && { region: regionOf(f.key, region) }),
            ...said(f.fields ?? [], plain, x),
          };
        })
        .sort((x, y) => x.from - y.from || x.to - y.to);
    else {
      for (const v of [given].flat())
        if (v !== "" && !known.some((o) => o.value === v)) throw new Error(`${f.key} has an unknown option`);
      out.values[f.key] = Array.isArray(given) ? [...new Set(given as string[])] : (given as string);
      const own = a.written?.[f.key];
      if (typeof own === "string" && known.some((o) => o.write && o.value === given))
        out.written[f.key] = text(f.key, own);
    }
  }
  return out;
}
/** Checks an annotation from a client. Returns it with only the known fields, or throws. */
export function accept(job: Pick<Job, "fields">, task: Task, raw: unknown): Annotation {
  const a = (isObject(raw) ? raw : {}) as Partial<Annotation>;
  const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? +v.toFixed(1) : 0);
  const out: Annotation = { ...said(job.fields, task, a), plays: count(a.plays), seconds: count(a.seconds) };
  const why = missing(job, task, out);
  if (why) throw new Error(why);
  return out;
}
/** All files that an annotation names. */
export const attachedIn = (fields: Field[], a: Said): Attached[] =>
  fields.flatMap((f) => {
    const v = a.values[f.key];
    if (f.type === "files") return (v ?? []) as Attached[];
    return f.type === "sections" ? ((v ?? []) as Section[]).flatMap((s) => attachedIn(f.fields ?? [], s)) : [];
  });
/** Keeps what still fits after a question or a task has changed, so a person does not begin from nothing. */
export function refit(fields: Field[], task: Task, a: Said): Said {
  const out: Said = { values: {}, written: {} };
  for (const f of fields) {
    const v = a.values[f.key];
    if (v === undefined || (f.type === "choice" || f.type === "text" ? typeof v !== "string" : !Array.isArray(v)))
      continue;
    const known = optionsOf(f, task);
    if (f.type === "choice" && !known.some((o) => o.value === v)) continue;
    if (f.type === "flags") out.values[f.key] = taken(v).filter((x) => known.some((o) => o.value === x));
    else if (f.type === "sections")
      out.values[f.key] = (v as Section[])
        .filter((s) => isObject(s) && s.values)
        .map((s) => ({
          from: s.from,
          to: s.to,
          ...(task.media?.[recording(f, task)]?.type === "scene" && s.target && { target: s.target }),
          ...(f.regions && s.region && { region: s.region }),
          ...refit(f.fields ?? [], plain, s),
        }));
    else out.values[f.key] = f.type === "files" ? (v as Attached[]).filter((x) => isObject(x)) : v;
    if (a.written[f.key] !== undefined) out.written[f.key] = a.written[f.key];
  }
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const cut = (words: string) => (words.length > 160 ? `${words.slice(0, 160)}…` : words);
/** Says in words what is different between what a person saw and what there is now. */
export function changes(before: Seen, now: Seen): string[] {
  const out: string[] = [];
  for (const f of before.fields) {
    const g = now.fields.find((x) => x.key === f.key);
    if (!g) out.push(`The question “${f.ask}” is gone`);
    else if (g.ask !== f.ask) out.push(`The question was “${f.ask}”`);
    else if (!same(f, g)) out.push(`What “${f.ask}” accepts has changed`);
  }
  for (const f of now.fields)
    if (!before.fields.some((x) => x.key === f.key)) out.push(`The question “${f.ask}” is new`);
  if (!same(before.intro, now.intro)) out.push("The introduction has changed");
  if (!same(before.source, now.source)) out.push("The kind of data has changed");
  const a = before.task,
    b = now.task,
    names = {
      patch: "patch",
      image: "image",
      audio: "recording",
      video: "video",
      scene: "3D scene",
      resource: "scene resource",
    };
  const was = (what: string, x?: string, y?: string) =>
    x !== y && out.push(x ? `The ${what} was “${cut(x)}”` : `The ${what} is new`);
  was("title", a.title, b.title);
  was("note", a.note, b.note);
  if (!same(a.text, b.text)) {
    // The marked words are what the question is about, so they come first.
    const marked = (t: Task) => (t.text ?? []).flatMap((w) => (w.marked ? [w.words] : [])).join(" … ");
    if (marked(a) !== marked(b)) was("marked text", marked(a), marked(b));
    const rest = (t: Task) => (t.text ?? []).filter((w) => !w.marked),
      [x, y] = [rest(a), rest(b)];
    if (!same(x, y)) {
      const n = x.findIndex((w, i) => !same(w, y[i]));
      out.push(n < 0 ? "There is more text around it" : `Other text was “${cut(x[n].words)}”`);
    } else if (marked(a) === marked(b)) out.push("The text has changed"); // only its order
  }
  if (!same(a.video, b.video)) out.push("The clip has changed");
  if (!same(a.options, b.options)) {
    const all = (t: Task) => Object.values(t.options ?? {}).flat(),
      [x, y] = [all(a), all(b)],
      before = out.length;
    for (const o of x) {
      const p = y.find((q) => q.value === o.value);
      if (!p) out.push(`The option “${cut(o.label)}” is gone`);
      else if (p.label !== o.label) out.push(`The option “${cut(p.label)}” was “${cut(o.label)}”`);
    }
    for (const p of y) if (!x.some((o) => o.value === p.value)) out.push(`The option “${cut(p.label)}” is new`);
    if (out.length === before) out.push("The task's own options have changed");
  }
  const media = Math.max(a.media?.length ?? 0, b.media?.length ?? 0);
  for (let n = 0; n < media; n++) {
    const x = a.media?.[n],
      y = b.media?.[n];
    if (!x || !y) out.push(`The ${names[required(x ?? y).type]} “${required(x ?? y).file}” is ${x ? "gone" : "new"}`);
    else if (before.files[n] !== now.files[n]) out.push(`The ${names[y.type]} “${y.file}” has other content`);
    else if (!same(x, y)) out.push(`The description of “${y.file}” has changed`);
  }
  return out;
}
