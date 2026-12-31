import { required } from "../src/required.ts";
import { useSyncExternalStore } from "react";
import type { Detail, Event, Overview, SaveRequest } from "../src/api";
import type { Annotation, Attached, Said, Saved } from "../src/jobs";
import { begin } from "./beside";
import { ahead } from "./media";
import { print } from "./prints";

/** An annotation the server has not confirmed. `first` says that the task had none before. */
export type Pending = SaveRequest & { first: boolean };
interface State {
  online: boolean;
  overview: Overview | null;
  /** Tasks this page has seen, or may need next, by `keyOf`. */
  tasks: Map<string, Detail>;
  /** The next tasks without an annotation, by job and audit. */
  queue: Map<string, string[]>;
  pending: Pending[];
  error: string | null;
}
const listOf = (job: string, audit?: string) => JSON.stringify([job, audit ?? ""]);
const keyOf = (job: string, task: string, audit?: string) => JSON.stringify([job, audit ?? "", task]);

// Each waiting annotation has its own entry, so two open tabs never overwrite each other's. The entry names the project,
// because another project may have used the same address, and its server would refuse the annotation.
let project = "",
  KEPT = "";
const kept = (): Pending[] =>
  Object.entries<string>(localStorage)
    .filter(([k]) => k.startsWith(KEPT))
    .map(
      ([, v]) =>
        JSON.parse(v) as {
          made: number;
          annotation?: Pending;
          answer: { save: string; job: string; item: string; material: string; answer: Annotation; first?: boolean };
        },
    )
    .sort((a, b) => a.made - b.made)
    // Before version 0.3, a task was called "item", and an annotation "answer".
    .map(({ annotation: a, answer: old }) => {
      if (a) return a;
      const { save, job, item: task, material, answer: annotation, first = true } = old;
      return { save, job, task, material, annotation, first };
    });
/** What a person has begun and not saved, and for which material. It outlives a reload and a change of the task. */
export interface Draft extends Said {
  material: string;
  made: number;
}
const draftKey = (job: string, task: string) => `annotate:draft:${project}:${JSON.stringify([job, task])}`;
export function draftOf(job: string, task: string): Draft | undefined {
  const text = localStorage.getItem(draftKey(job, task));
  return text ? (JSON.parse(text) as Draft) : undefined;
}
export function keepDraft(job: string, task: string, draft: Omit<Draft, "made"> | null) {
  try {
    if (draft) localStorage.setItem(draftKey(job, task), JSON.stringify({ ...draft, made: Date.now() }));
    else localStorage.removeItem(draftKey(job, task));
  } catch {
    // The browser has no room left. The work goes on, it only would not outlive a reload.
  }
}
let state: State = { online: false, overview: null, tasks: new Map(), queue: new Map(), pending: [], error: null };
const listeners = new Set<() => void>();
function set(change: Partial<State>) {
  state = { ...state, ...change };
  listeners.forEach((l) => l());
}
export const useAnnotations = () =>
  useSyncExternalStore(
    (l) => (
      listeners.add(l),
      () => {
        listeners.delete(l);
      }
    ),
    () => state,
  );

class Refused extends Error {}
/** Asks the backend. API.md describes it. */
export async function ask<T>(method: string, path: string, body?: object): Promise<T> {
  const r = await fetch(`/api/v2/${path}`, {
    method,
    ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const value: unknown = await r.json();
  const message = value && typeof value === "object" && "error" in value ? String(value.error) : r.statusText;
  if (r.ok) return value as T;
  throw r.status < 500 ? new Refused(message) : new Error(message);
}
const at = (...parts: string[]) => parts.map(encodeURIComponent).join("/");
/** The Mac app draws some tasks by itself, and calls this for what a person said there. See app/Sources/WebTask.swift. */
Object.assign(globalThis, {
  async makePrints(job: string, task: string) {
    const [d, { jobs }] = await Promise.all([
        ask<Detail>("GET", at("jobs", job, "tasks", task)),
        ask<Overview>("GET", "overview"),
      ]),
      fields = jobs.find((j) => j.id === job)?.fields;
    if (fields && d.annotation && !d.annotation.printed) await print(d, fields, d.annotation);
  },
});

let events: EventSource | undefined,
  heard = 0,
  greeted = false, // the server has said which project it has
  sending = false,
  looking = false,
  lookAgain = false,
  again: ReturnType<typeof setTimeout> | undefined;
/** The task on the screen. It is asked for again when something changes. */
let shown: { job: string; task: string; audit?: string } | undefined;
/** Tasks annotated here since the last list of open ones was made. */
const annotated = new Set<string>();

async function look() {
  if (looking) {
    lookAgain = true;
    return;
  }
  looking = true;
  try {
    do {
      lookAgain = false;
      const overview = await ask<Overview>("GET", "overview");
      if (project !== overview.project) {
        project = overview.project;
        KEPT = `annotate:pending:${project}:`;
        set({ pending: kept(), tasks: new Map(), queue: new Map() });
      }
      greeted = true;
      document.title = overview.title;
      set({ overview });
      if (shown) await open(shown.job, shown.task, shown.audit);
      push().catch(console.error);
    } while (lookAgain);
  } catch {
    // The events notice when the server is away, and this runs again when it is back.
  } finally {
    looking = false;
  }
}
/** Loads a task, and the next open ones, so the person can go on while the server is away. */
export async function open(job: string, task: string, audit?: string) {
  shown = { job, task, audit };
  const get = (ahead: number) =>
    ask<Detail>(
      "GET",
      `${at("jobs", job, "tasks", task)}?${new URLSearchParams({ ahead: String(ahead), download: "", ...(audit && { audit }) })}`,
    );
  try {
    // The next ones can take long: the server gets and checks all of their files. The first one does not wait for them.
    if (!state.tasks.has(keyOf(job, task, audit))) {
      const d = await get(0);
      set({ tasks: new Map(state.tasks).set(keyOf(job, task, audit), d) });
    }
    const d = await get(10),
      tasks = new Map(state.tasks),
      queue = new Map(state.queue);
    if (tasks.size > 500) tasks.clear();
    for (const x of [d, ...d.next]) tasks.set(keyOf(job, x.id, audit), x);
    queue.set(
      listOf(job, audit),
      d.next.map((x) => x.id),
    );
    set({ tasks, queue });
    ahead(d);
  } catch (e) {
    if (e instanceof Refused) {
      const tasks = new Map(state.tasks);
      tasks.delete(keyOf(job, task, audit));
      set({ tasks, error: `${e.message}.` });
    } else if (greeted && state.online) set({ error: `${(e as Error).message}.` });
  }
}
/** Asks again for the task on the screen. */
export const reload = () => {
  if (shown) open(shown.job, shown.task, shown.audit).catch(console.error);
};
export const close = () => (shown = undefined);
export const known = (s: State, job: string, task: string, audit?: string) => s.tasks.get(keyOf(job, task, audit));
/** The next task to annotate, as far as this page knows. */
export const nextOpen = (job: string, task: string, audit?: string) =>
  state.queue
    .get(listOf(job, audit))
    ?.find(
      (i) => i !== task && !annotated.has(keyOf(job, i)) && !state.pending.some((p) => p.job === job && p.task === i),
    );

/** What the person saw for an annotation that is on its way. */
const given = new Map<string, Detail>();
/** One at a time and in order, so the last annotation given is also the last one stored. */
async function push(): Promise<void> {
  const [next] = state.pending;
  if (!next || !greeted || sending) return;
  sending = true;
  try {
    const { first, ...request } = next;
    const saved = await ask<Saved>("POST", "annotations", request);
    drop(next.save, null);
    const d = given.get(next.save),
      fields = state.overview?.jobs.find((j) => j.id === next.job)?.fields;
    given.delete(next.save);
    // Without the task, as after a reload, it is done when somebody opens it again.
    if (d && fields) print(d, fields, saved).catch(() => {});
  } catch (e) {
    if (e instanceof Refused) {
      // The person's work is not thrown away. The task offers it again.
      const { values, written } = next.annotation;
      keepDraft(next.job, next.task, { material: next.material, values, written });
      annotated.delete(keyOf(next.job, next.task));
      drop(next.save, `Not saved: ${e.message}. What you had is kept in the task.`);
    } else {
      // A failed fetch only means that the server is away, which the page shows already.
      if (!(e instanceof TypeError))
        set({ error: `${(e as Error).message}. Your annotation is kept on this phone and sent again.` });
      sending = false;
      {
        setTimeout(() => {
          push().catch(console.error);
        }, 3000);
        return;
      }
    }
  }
  sending = false;
  return push();
}
function drop(save: string, error: string | null) {
  localStorage.removeItem(KEPT + save);
  set({ pending: state.pending.filter((p) => p.save !== save), error });
}
function connect() {
  clearTimeout(again);
  events?.close();
  const now = (events = new EventSource("/api/v2/events"));
  heard = Date.now();
  now.onmessage = (e) => {
    heard = Date.now();
    if (!state.online) set({ online: true });
    const event: Event | { type: "alive" } = JSON.parse(String(e.data)) as Event | { type: "alive" };
    if (event.type === "changed" || event.type === "saved") look().catch(console.error);
    if (event.type === "labelling" && state.overview)
      set({ overview: { ...state.overview, labelling: event.labelling } });
  };
  now.onerror = () => {
    if (events !== now) return;
    now.close();
    events = undefined;
    set({ online: false });
    again = setTimeout(connect, 2000);
  };
}
/** iOS stops connections of a page in the background, and may not say so. */
function check() {
  if (document.hidden || (events && Date.now() - heard < 15_000)) return;
  if (events) set({ online: false });
  connect();
}
export function start() {
  begin();
  connect();
  setInterval(check, 5000);
  document.addEventListener("visibilitychange", check);
}

/** Sends an image or a recording. It has to arrive before an annotation can name it. */
export async function attach(job: string, file: File): Promise<Attached> {
  const r = await fetch(`/api/v2/${at("jobs", job, "files")}?name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    body: file,
  }).catch(() => Promise.reject(new Error("Adding a file needs the connection to the computer")));
  const value: unknown = await r.json();
  const message = value && typeof value === "object" && "error" in value ? String(value.error) : r.statusText;
  if (!r.ok) throw new Error(message);
  return value as Attached;
}
/** Waits until nothing is on its way any more. False when the server is away. */
export async function settled(): Promise<boolean> {
  for (let n = 0; n < 60 && state.pending.length; n++) {
    if (!state.online) return false;
    await new Promise((done) => setTimeout(done, 50));
  }
  return state.online && !state.pending.length;
}

export function submit(d: Detail, annotation: Annotation) {
  // crypto.randomUUID needs https, and this page has none on the local network.
  const save = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const first = !d.annotation && !state.pending.some((p) => p.job === d.job && p.task === d.id);
  const next: Pending = { save, job: d.job, task: d.id, material: required(d.material), annotation, first };
  localStorage.setItem(KEPT + save, JSON.stringify({ made: Date.now(), annotation: next }));
  keepDraft(d.job, d.id, null);
  annotated.add(keyOf(d.job, d.id));
  given.set(save, d);
  set({ pending: [...state.pending, next], error: null });
  push().catch(console.error);
}
