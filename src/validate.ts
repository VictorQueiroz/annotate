import { required } from "./required.ts";
import { flat, modern, optionsOf, recording, type Category, type Field, type Job, type Task } from "./jobs.ts";

type Check = (v: unknown, at: string, wrong: (at: string, why: string) => void) => void;
const rule =
  (ok: (v: unknown) => boolean, why: string): Check =>
  (v, at, wrong) =>
    ok(v) || wrong(at, why);
const text = rule((v) => typeof v === "string" && !!v.trim(), "must be a text that is not empty"),
  anyText = rule((v) => typeof v === "string", "must be a text"),
  yes = rule((v) => typeof v === "boolean", "must be true or false");
const oneOf = (...all: string[]) => rule((v) => all.includes(v as string), `must be one of ${all.join(", ")}`);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const list =
  (each: Check, least = 1): Check =>
  (v, at, wrong) => {
    if (!Array.isArray(v) || v.length < least)
      return wrong(at, `must be a list${least ? ` of at least ${least}` : ""}`);
    v.forEach((e, i) => each(e, `${at}[${i}]`, wrong));
  };
const map =
  (each: Check): Check =>
  (v, at, wrong) => {
    if (!isObject(v)) return wrong(at, "must be an object");
    for (const [k, e] of Object.entries(v)) each(e, `${at}.${k}`, wrong);
  };
/** A key that ends in "?" may be left out. An unknown key is an error, because it is usually a typing mistake. */
const object = (shape: Record<string, Check>): Check => {
  const known = new Map(
    Object.entries(shape).map(([k, check]) => [k.replace("?", ""), [check, k.endsWith("?")] as const]),
  );
  return (v, at, wrong) => {
    if (!isObject(v)) return wrong(at, "must be an object");
    for (const k of Object.keys(v)) if (!known.has(k)) wrong(`${at}.${k}`, "is not a known key");
    for (const [k, [check, optional]] of known) {
      if (v[k] !== undefined) check(v[k], `${at}.${k}`, wrong);
      else if (!optional) wrong(`${at}.${k}`, "is missing");
    }
  };
};

export const JOB_ID = /^[a-z0-9-]+$/;
/** A relative path that stays in its folder and has no hidden parts. */
export const safePath = (v: unknown): v is string =>
  typeof v === "string" && !/[\\\0]/.test(v) && v.split("/").every((part) => part && !part.startsWith("."));

const option = object({ value: text, label: text, "badge?": text, "write?": yes, "noClip?": yes });
const clip = rule(
  (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) && v[0] >= 0 && v[0] < v[1],
  "must be [start, end] in seconds",
);
const taskShape = {
  "category?": text,
  "relations?": list(object({ kind: oneOf("after", "part", "related"), task: text, "as?": text }), 0),
  "disabled?": rule((v) => typeof v === "string" && !!v.trim(), 'must say why, as in "The recording is silent"'),
  "title?": anyText,
  "note?": anyText,
  "text?": list(object({ words: anyText, "marked?": yes, "who?": anyText }), 0),
  "media?": list(
    object({
      type: oneOf("image", "audio", "video", "scene", "patch", "resource"),
      file: rule(safePath, "must be a file in the job's folder, without hidden parts"),
      "alt?": anyText,
      "sha256?": rule((v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v), "must have 64 hex digits"),
    }),
    0,
  ),
  "video?": object({ youtube: text, clip }),
  "options?": map(list(option, 0)),
};
const whole = rule((v) => Number.isInteger(v) && (v as number) >= 0, "must be a whole number from 0");
const field = {
  key: text,
  ask: text,
  "options?": list(option, 0),
  "optional?": yes,
};
const taskFile = object({ "id?": text, ...taskShape });
const category: Check = (v, at, wrong) =>
  object({
    id: rule((x) => typeof x === "string" && !!x.trim() && !x.includes("/"), "must be a text without a slash"),
    title: text,
    "intro?": anyText,
    "categories?": list(category, 0),
  })(v, at, wrong);
const shape = object({
  id: rule((v) => typeof v === "string" && JOB_ID.test(v), "must have only small letters, digits and dashes"),
  title: text,
  "intro?": anyText,
  "source?": text,
  fields: list(
    object({
      ...field,
      type: oneOf("choice", "flags", "text", "files", "sections"),
      "media?": whole,
      "regions?": yes,
      "fields?": list(object({ ...field, type: oneOf("choice", "flags", "text", "files") }), 0),
    }),
  ),
  "categories?": list(category, 0),
  "tasks?": list(object({ id: text, ...taskShape })),
});

function unique(names: string[], what: string, found: string[]) {
  const seen = new Set<string>();
  for (const n of names) {
    if (seen.has(n)) {
      found.push(`two ${what} share the name "${n}"`);
      return;
    }
    seen.add(n);
  }
}
const takesOptions = (f: Field) => f.type === "choice" || f.type === "flags";
/** What is wrong with questions, whatever the tasks are. */
function fieldMistakes(fields: Field[], found: string[]) {
  unique(
    fields.map((f) => f.key),
    "questions",
    found,
  );
  for (const f of fields) {
    if (!takesOptions(f) && f.options) found.push(`question "${f.key}" is of type ${f.type} and cannot have options`);
    if (takesOptions(f) && f.optional) found.push(`question "${f.key}": a ${f.type} cannot be optional`);
    if (f.type !== "choice" && f.options?.some((o) => o.write))
      found.push(`question "${f.key}": only a choice can have an option with "write"`);
    if (f.type === "sections") {
      fieldMistakes(f.fields ?? [], found);
      for (const g of f.fields ?? [])
        if (takesOptions(g)) {
          if (!g.options?.length) found.push(`question "${g.key}" has no options`);
          unique(
            (g.options ?? []).map((o) => o.value),
            `options for "${g.key}"`,
            found,
          );
        }
    } else if (f.fields || f.media !== undefined || f.regions !== undefined)
      found.push(`question "${f.key}": only sections can have "fields", "media" or "regions"`);
  }
}
/** What is wrong with a task, given its job's questions. */
function taskMistakes(job: Job, i: Task, found: string[]) {
  if (i.media?.some((m) => m.type === "resource") && !i.media.some((m) => m.type === "scene"))
    found.push("A scene resource needs a scene");
  if (i.category !== undefined && !flat(job.categories).some((c) => c.path === i.category))
    found.push(`task "${i.id}" is in the category "${i.category}", which the job does not have`);
  if (i.relations?.some((r) => r.task === i.id)) found.push(`task "${i.id}" has a relation to itself`);
  for (const key of Object.keys(i.options ?? {}))
    if (!job.fields.some((f) => f.key === key && takesOptions(f)))
      found.push(`task "${i.id}" has options for "${key}", which is not a question with options`);
  for (const f of job.fields) {
    if (f.type === "sections") {
      const type = i.media?.[recording(f, i)]?.type;
      if (f.regions ? type !== "video" : type !== "audio" && type !== "video" && type !== "scene" && type !== "patch")
        found.push(`task "${i.id}" has no ${f.regions ? "video" : "recording or video or 3D scene"} for "${f.key}"`);
    }
    if (!takesOptions(f)) continue;
    const options = optionsOf(f, i);
    if (f.type !== "choice" && i.options?.[f.key]?.some((o) => o.write))
      found.push(`question "${f.key}": only a choice can have an option with "write"`);
    if (!options.length) found.push(`task "${i.id}" has no options for "${f.key}"`);
    unique(
      options.map((o) => o.value),
      `options for "${f.key}" of task "${i.id}"`,
      found,
    );
  }
}

/** Finds relations to tasks that do not exist, and tasks that wait for each other or are parts of each other. */
export function relationMistakes(tasks: Iterable<Pick<Task, "id" | "relations">>): string[] {
  const all = new Map([...tasks].map((t) => [t.id, t.relations ?? []])),
    found: string[] = [];
  for (const [id, relations] of all)
    for (const r of relations)
      if (!all.has(r.task)) found.push(`task "${id}" has a relation to "${r.task}", which does not exist`);
  for (const kind of ["after", "part"] as const) {
    // Takes away what depends on nothing, again and again. What is left goes in a circle, or hangs on one.
    const waits = new Map<string, number>(),
      behind = new Map<string, string[]>();
    for (const [id, relations] of all)
      for (const r of relations)
        if (r.kind === kind && r.task !== id && all.has(r.task)) {
          waits.set(id, (waits.get(id) ?? 0) + 1);
          behind.set(r.task, [...(behind.get(r.task) ?? []), id]);
        }
    const free = [...behind.keys()].filter((id) => !waits.get(id));
    for (const id of free)
      for (const next of behind.get(id) ?? []) {
        waits.set(next, required(waits.get(next)) - 1);
        if (!waits.get(next)) free.push(next);
      }
    const stuck = [...waits]
      .filter(([, n]) => n)
      .map(([id]) => `"${id}"`)
      .sort();
    if (stuck.length)
      found.push(
        `tasks ${kind === "after" ? "wait for each other" : "are parts of each other"}: ${stuck.slice(0, 10).join(", ")}`,
      );
  }
  return found;
}
/** Lists every mistake in a job, so all of them can be fixed at once. */
export function mistakes(raw: unknown): string[] {
  const found: string[] = [];
  raw = modern(raw);
  shape(raw, "job", (at, why) => found.push(`${at} ${why}`));
  if (found.length) return found;
  const job = raw as Job;
  fieldMistakes(job.fields, found);
  unique(job.tasks?.map((i) => i.id) ?? [], "tasks", found);
  const branch = (all: Category[] = [], at = "") => {
    unique(
      all.map((c) => c.id),
      at ? `categories in "${at}"` : "categories",
      found,
    );
    for (const c of all) branch(c.categories, at + c.id);
  };
  branch(job.categories);
  for (const i of job.tasks ?? []) taskMistakes(job, i, found);
  if (job.tasks) found.push(...relationMistakes(job.tasks));
  return found;
}
/** Reads a task that is a file of its own. Its id is its path, so the file does not have to repeat it. */
export function readTask(job: Job, id: string, raw: unknown): { task: Task; found: string[] } {
  const found: string[] = [];
  taskFile(raw, "task", (at, why) => found.push(`${at} ${why}`));
  if (!found.length && (raw as Task).id !== undefined && (raw as Task).id !== id)
    found.push(`task.id must be "${id}", like the name of its file`);
  const task = { ...(isObject(raw) ? raw : {}), id } as Task;
  if (!found.length) taskMistakes(job, task, found);
  return { task, found };
}
export function validate(raw: unknown): Job {
  const found = mistakes(raw);
  if (found.length) throw new Error(found.join("; "));
  return modern(raw) as Job;
}
