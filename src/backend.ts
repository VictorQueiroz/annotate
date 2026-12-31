import { required } from "./required.ts";
// Everything annotate can do, without any way of talking to it. The HTTP server, the command line and so also the web
// page and the Mac app use this one class.
import { createHash, randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { agreed } from "./agreement.ts";
import type {
  Agreement,
  AgreementOn,
  AuditInfo,
  CategoryInfo,
  Detail,
  Event,
  Imported,
  JobInfo,
  Labelling,
  Overview,
  Page,
  Past,
  Report,
  SaveRequest,
} from "./api.ts";
import { chances, draw, estimate, type Pick } from "./audit.ts";
import { disk } from "./disk.ts";
import {
  accept,
  attachedIn,
  changes,
  flat,
  taken,
  type Attached,
  type Field,
  type Job,
  type Saved,
  type Task,
} from "./jobs.ts";
import { INSTRUCTIONS, openLabeller, promptFor, Unable, type Said } from "./label.ts";
import { ATTACHED, kindOf, sealOf, seenOf } from "./layout.ts";
import { findLfs, lfs, lfsName } from "./lfs.ts";
import { acceptPrints, partsOf, type Print } from "./prints.ts";
import { bytesOf, soundOf } from "./sound.ts";
import { hash, hashOf, type Part, type Storage } from "./storage.ts";
import { Store, type Read, type Scope } from "./store.ts";
import { sync, type Known, type Synced } from "./sync.ts";
import { line, readTraces, taskOf, type Kind, type TraceFile } from "./trace.ts";
import { JOB_ID, mistakes, readTask } from "./validate.ts";

/** The request is wrong and will stay wrong, so sending it again does not help. */
export class Refused extends Error {}
export interface BackendOptions {
  folder: string;
  /** Where the index and the memory of the last sync are kept. */
  home: string;
  annotator?: string;
  title?: string;
  remote?: Storage;
  /** The remote's address, which tells its memory apart. */
  address?: string;
  /** Download a task's files when somebody opens it, and not before. */
  later?: boolean;
  /** The Git LFS address, when it cannot be found from the folder. */
  lfs?: string;
  log?: (text: string) => void;
}
type Head = Omit<Job, "tasks">;
interface Label extends Partial<Said> {
  task: string;
  material: string;
  error?: string;
}
export interface Audit {
  id: string;
  job: string;
  question: string;
  run: string;
  model: string;
  at: string;
  budget: number;
  seed: string;
  /** All tasks that had a label. */
  tasks: number;
  /** How often the model said each value. */
  said: Record<string, number>;
  picks: Pick[];
}
/** What a person is asked about each step of an agent, unless the import brings its own questions. */
const STEPS: Omit<Head, "id"> = {
  title: "Check what the agent did",
  intro:
    "Each task is one step of an agent. Judge only the step itself, with what the agent could know at that time. Choose “Wrong” only if you can see a clear mistake.",
  source: "observer",
  fields: [
    {
      key: "step",
      ask: "Was this step right?",
      type: "choice",
      options: [
        { value: "right", label: "Right" },
        { value: "wrong", label: "Wrong" },
        { value: "needless", label: "Not wrong, but not needed" },
        { value: "cant_tell", label: "I can't tell" },
      ],
    },
  ],
};
const json = JSON.stringify;
const short = (text: string, n: number) => createHash("sha256").update(text).digest("hex").slice(0, n);

export class Backend {
  /** The files on this computer. */
  readonly files: Storage;
  readonly store: Store;
  readonly annotator: string;
  readonly title: string;
  labelling: Labelling | null = null;
  readonly #o: BackendOptions;
  readonly #listeners = new Set<(e: Event) => void>();
  readonly #writing = new Map<string, Promise<Saved>>();
  #lfs?: Storage;
  #stop = false;

  constructor(o: BackendOptions) {
    this.#o = o;
    this.files = disk(o.folder);
    this.store = new Store(this.files, o.folder, o.home);
    this.annotator = o.annotator?.trim() || "a1";
    this.title = o.title ?? "Annotations";
  }
  /** Calls back on every change. Returns a function that ends it. */
  listen(l: (e: Event) => void) {
    this.#listeners.add(l);
    return () => {
      this.#listeners.delete(l);
    };
  }
  #tell = (e: Event) => this.#listeners.forEach((l) => l(e));
  #told = 0;
  /** Lets clients know, at most twice a second while many things change. */
  changed(now = false) {
    if (this.store.revision === this.#told || (!now && Date.now() - this.#toldAt < 500)) return;
    this.#told = this.store.revision;
    this.#toldAt = Date.now();
    this.#tell({ type: "changed", revision: this.#told });
  }
  #toldAt = 0;

  /** Looks for changes in the folder. With `all`, it returns only when every task was read. */
  async refresh(all = true) {
    await this.store.scan();
    this.changed(true);
    const read = async () => {
      while (await this.store.read()) this.changed();
      this.changed(true);
    };
    if (all) await read();
    else if (!this.#reading) this.#reading = read().finally(() => (this.#reading = undefined));
  }
  #reading?: Promise<void>;

  /** What `download` brought from the remote since the last sync. */
  #came: Known = {};
  async sync(prefer?: "local" | "remote"): Promise<Synced> {
    const { remote, folder, home, address, later } = this.#o;
    if (!remote) throw new Error("there is no remote");
    const memory = join(home, "sync", `${short(`${folder}\n${address}`, 16)}.json`);
    if (!this.#syncing++) this.changed(true);
    try {
      await mkdir(folder, { recursive: true });
      return await sync(
        this.files,
        remote,
        memory,
        prefer,
        later ? (folders) => this.store.far(folders) : undefined,
        this.#came,
      );
    } finally {
      if (!--this.#syncing) this.changed(true);
    }
  }
  #syncing = 0;
  get syncs() {
    return !!this.#o.remote;
  }
  /** Whether files wait in the remote until somebody opens them. */
  get later() {
    return !!this.#o.later;
  }
  /** Sends one new file at once. The next sync would do it too, but it has to list everything first. */
  #share(file: string, data: Uint8Array) {
    if (this.#o.later)
      this.#o.remote?.write(file, data).catch((e: Error) => this.#o.log?.(`not synced, will try again: ${e.message}`));
  }
  async #write(file: string, text: string) {
    await this.store.write(file, text);
    this.#share(file, Buffer.from(text));
  }

  overview(): Overview {
    const { store, annotator } = this;
    return {
      project: short(this.#o.folder, 12),
      title: this.title,
      annotator,
      revision: store.revision,
      unread: required(store.q("SELECT count(*) n FROM tasks WHERE fresh = 0").get()).n as number,
      remote: this.syncs,
      syncing: this.#syncing > 0,
      jobs: store.jobs().map((head) => this.#info(head)),
      problems: [...store.problems()].map(([file, all]) => ({ file, all })),
      labelling: this.labelling,
    };
  }
  #info(head: Head): JobInfo {
    const { store, annotator } = this;
    return {
      ...head,
      categories: this.#categories(head),
      tasks: store.count(head.id, { annotator, show: "enabled" }),
      disabled: store.count(head.id, { annotator, show: "disabled" }),
      annotated: store.count(head.id, { annotator, show: "annotated" }),
      changed: store.count(head.id, { annotator, show: "changed" }),
      audits: this.#audits(head.id),
      runs: (
        store.q("SELECT id, body FROM runs WHERE job = ? ORDER BY at").all(head.id) as { id: string; body: string }[]
      ).map(({ id, body }) => {
        const { model, at } = JSON.parse(body) as { model: string; at: string };
        const n = required(store.q("SELECT count(*) n FROM labels WHERE job = ? AND run = ?").get(head.id, id))
          .n as number;
        return { id, model, at, labelled: n };
      }),
    };
  }
  #audits(job: string): AuditInfo[] {
    const all = this.store.q("SELECT body FROM audits WHERE job = ? ORDER BY at").all(job) as { body: string }[];
    return all.map(({ body }) => {
      const a = JSON.parse(body) as Audit,
        scope = { audit: a.id, annotator: this.annotator },
        annotated = this.store.count(job, { ...scope, show: "annotated" }),
        off = this.store.count(job, { ...scope, show: "disabled" }),
        open = this.store.count(job, { ...scope, show: "open" }),
        all = this.store.count(job, scope);
      return {
        id: a.id,
        question: a.question,
        model: a.model,
        at: a.at,
        // Nobody can annotate a disabled task, so the check does not wait for it.
        tasks: a.picks.length - (off && all - open - annotated),
        annotated,
      };
    });
  }
  #head(job: string): Head {
    const head = this.store.head(job);
    if (head) return head;
    const why = this.store.problems().get(`${job}/job.json`);
    throw new Refused(why ? `${job} has mistakes: ${why.join("; ")}` : `there is no job ${job}`);
  }

  #categories(head: Head): CategoryInfo[] {
    return flat(head.categories).map(({ path, title, intro }) => {
      const scope = { annotator: this.annotator, category: path };
      return {
        path,
        title,
        ...(intro !== undefined && { intro }),
        tasks: this.store.count(head.id, { ...scope, show: "enabled" }),
        annotated: this.store.count(head.id, { ...scope, show: "annotated" }),
      };
    });
  }
  /** One part of a job's list. */
  async page(job: string, scope: Omit<Scope, "annotator">, offset: number, limit: number): Promise<Page> {
    this.#head(job);
    const { revision } = this.store,
      { total, rows } = await this.store.list(job, { ...scope, annotator: this.annotator }, offset, limit);
    return {
      revision,
      total,
      offset,
      rows: rows.map(({ id, title, category, state, problem, disabled, annotated, given, material }) => ({
        id,
        title,
        category,
        state,
        problem,
        disabled,
        annotated: !!annotated,
        changed: !!given && !annotated && material !== null,
        waiting: !annotated && !disabled && this.store.waiting(job, id, this.annotator).length > 0,
      })),
    };
  }
  /** One task with everything a person needs to annotate it. */
  async detail(
    job: string,
    id: string,
    o: { audit?: string; ahead?: number; download?: boolean } = {},
  ): Promise<Detail> {
    if (o.download) await this.download(job, [id]);
    const s: Scope = { annotator: this.annotator, audit: o.audit },
      found = await this.store.now(job, id);
    const place = this.store.around(job, s, id);
    if (!found || !place) throw new Refused("this task no longer exists");
    if ("problem" in found) throw new Error(found.problem);
    const { now } = found,
      past = this.store.history(job, id, this.annotator),
      // The latest one that was given for what the task is now.
      last = past.find((a) => a.material === now.material);
    const ahead = o.ahead ? this.store.nextOpen(job, s, id, o.ahead) : [];
    const next = await Promise.all(
      // One that cannot be downloaded right now must not keep this one from being shown.
      ahead.map((i) => this.detail(job, i, { audit: o.audit, download: o.download }).catch(() => undefined)),
    );
    return {
      job,
      id,
      task: now.task ?? null,
      material: now.problem ? null : now.material,
      files: now.files,
      state: now.state,
      problem: now.problem,
      disabled: now.task?.disabled ?? null,
      relations: this.store
        .relations(job, id, this.annotator)
        .map((r) => ({ ...r, as: r.as ?? undefined, back: !!r.back, annotated: !!r.annotated })),
      waiting: this.store.waiting(job, id, this.annotator),
      at: place.at,
      total: this.store.count(job, s),
      before: place.before ?? null,
      after: place.after ?? null,
      annotation: last
        ? {
            values: last.values,
            written: last.written,
            plays: last.plays,
            seconds: last.seconds,
            at: last.at,
            save: last.save,
            printed: await this.#has(`${job}/prints/${last.save}.json`),
          }
        : null,
      reopened:
        now.material && !last && past[0] ? { at: past[0].at, changes: this.#changes(found.head, now, past[0]) } : null,
      given: past.length,
      next: next.filter((n) => !!n),
    };
  }
  /** What is different between what an annotation was given for and what the task is now. */
  #changes(head: Head, now: Read, a: Saved): string[] {
    const seen = a.material === now.material ? undefined : this.store.seen(a.job, a.material);
    return seen && now.task ? changes(seen, seenOf(head, now.task, now.files)) : [];
  }
  /** Every annotation to a task, newest first, also those for what it was before. Without an annotator, those of everyone. */
  async history(job: string, id: string, annotator?: string): Promise<Past[]> {
    const found = await this.store.now(job, id);
    if (found && "problem" in found) throw new Error(found.problem);
    return this.store.history(job, id, annotator).map((a) => ({
      ...a,
      current: !!found && a.material === found.now.material,
      changes: found ? this.#changes(found.head, found.now, a) : [],
      seen: this.store.seen(job, a.material) ?? null,
    }));
  }
  /** The first task without an annotation, or else the first that is not disabled, or the first of all. */
  async first(job: string, audit?: string, category?: string): Promise<{ id: string | null; open: boolean }> {
    const s = { annotator: this.annotator, audit, category },
      [open] = this.store.nextOpen(job, s, undefined, 1);
    if (open !== undefined) return { id: open, open: true };
    for (const show of ["enabled", "all"] as const) {
      const [row] = (await this.store.list(job, { ...s, show }, 0, 1)).rows;
      if (row) return { id: row.id, open: false };
    }
    return { id: null, open: false };
  }
  /**
   * The name of a file that a task shows. Other files cannot be asked for. With `material`, it is refused when the task
   * is no longer what the client believes it is.
   */
  async media(job: string, id: string, n: number, material?: string): Promise<string | undefined> {
    const row = this.store.q("SELECT body FROM tasks WHERE job = ? AND id = ?").get(job, id) as
        { body: string | null } | undefined,
      head = row && this.store.head(job);
    if (!head) return;
    const now = await this.store.look(head, id, row.body),
      file = now.task?.media?.[n]?.file;
    if (file && material && material !== now.material) throw new Refused("this task has changed. Load it again");
    return file && `${job}/${file}`;
  }

  /** The sound of a video alone, in a new file. Null when it has none, undefined when it cannot be taken out here. */
  async sound(name: string): Promise<{ size: number; bytes: AsyncIterable<Uint8Array> } | null | undefined> {
    const info = await this.files.stat(name),
      read = (part: Part) => this.files.read(name, part),
      // A damaged one may still play, so the page tries it as a whole.
      found = info && (await soundOf(read, info.size).catch(() => undefined));
    if (!found) return found;
    async function* bytes() {
      yield required(found).head;
      yield* bytesOf(read, required(found).parts);
    }
    return { size: found.size, bytes: bytes() };
  }
  #has = async (file: string) => !!(await this.files.stat(file)) || this.store.farVersion(file) !== undefined;
  /** The prints of what an annotation is about. Undefined when there are none. */
  async prints(job: string, save: string): Promise<Print[] | undefined> {
    const at = `${job}/prints/${save}.json`;
    if (!this.#saved(job, save) || !(await this.#has(at))) return;
    if (!(await this.files.stat(at))) await this.files.write(at, await required(this.#o.remote).read(at));
    return (JSON.parse(Buffer.from(await this.files.read(at)).toString()) as { parts: Print[] }).parts;
  }
  /** Keeps the prints of an annotation. A client makes them, because only it can decode every kind of file. */
  async print(job: string, save: string, raw: unknown): Promise<{ parts: number }> {
    const saved = this.#saved(job, save),
      seen = saved && this.store.seen(job, saved.material);
    if (!saved || !seen || saved.annotator !== this.annotator) throw new Refused("there is no such annotation");
    let parts: Print[];
    try {
      parts = acceptPrints(raw, partsOf(seen.fields, seen.task, saved), seen.files);
    } catch (e) {
      throw new Refused((e as Error).message);
    }
    const at = `${job}/prints/${save}.json`;
    if (!(await this.#has(at))) await this.#write(at, json({ version: 1, parts }) + "\n");
    return { parts: parts.length };
  }
  #saved(job: string, save: string): Saved | undefined {
    const row = this.store.q("SELECT body FROM annotations WHERE save = ? AND job = ?").get(save, job);
    return row && (JSON.parse(row.body as string) as Saved);
  }

  /** Keeps an image or a recording that a person adds to an annotation. The same file is stored once. */
  async attach(job: string, name: string, data: Uint8Array): Promise<Attached> {
    this.#head(job);
    const kind = kindOf(data);
    if (!kind) throw new Refused("only images and recordings can be added");
    const file = `files/${createHash("sha256").update(data).digest("hex")}.${kind.ending}`,
      at = `${job}/${file}`;
    // A damaged copy is replaced.
    if (!(await this.files.stat(at)) || (await hashOf(this.files, at)) !== required(ATTACHED.exec(file))[1]) {
      await this.files.write(at, data);
      this.#share(at, data);
    }
    return { file, type: kind.type, name: name.slice(0, 200) };
  }
  /** The name of an attached file, after a check that it is still what the person added. */
  async attached(job: string, file: string): Promise<string | undefined> {
    const at = `${job}/${file}`,
      sum = ATTACHED.exec(file)?.[1];
    if (!sum || !this.store.head(job)) return;
    if (!(await this.files.stat(at))) {
      if (this.store.farVersion(at) === undefined || !this.#o.remote) return;
      await this.files.write(at, await this.#o.remote.read(at));
    }
    if ((await hashOf(this.files, at)) !== sum) throw new Error(`${file} was changed after it was added`);
    return at;
  }

  /** Downloads what tasks show, from the storages that have it. Returns how many files came. */
  async download(job: string, ids: string[]): Promise<number> {
    let came = 0;
    const { remote, folder } = this.#o;
    // A task's own file has to be read first. It names the others.
    for (let round = 0; round < 4; round++) {
      // What to read, from where, and which files here it belongs in.
      const wanted = new Map<string, { from: Storage; name: string; files: Set<string> }>();
      for (const id of ids) {
        const found = await this.store.now(job, id);
        if (!found || "problem" in found) continue;
        for (const m of found.now.missing) {
          if (m.pointer)
            this.#lfs ??= lfs(
              { ...(await findLfs(folder)), ...(this.#o.lfs && { address: this.#o.lfs }) },
              { token: process.env.ANNOTATE_LFS_TOKEN, alone: !!process.env.ANNOTATE_APP },
            );
          const from = m.pointer ? this.#lfs : remote,
            name = m.pointer ? lfsName(m.pointer) : `${job}/${m.file}`;
          if (!from) throw new Error("this task is in a remote that is not set up here");
          const known = wanted.get(name);
          if (known) known.files.add(`${job}/${m.file}`);
          else wanted.set(name, { from, name, files: new Set([`${job}/${m.file}`]) });
        }
      }
      if (!wanted.size) break;
      const waiting = wanted.values();
      const work = await Promise.allSettled(
        Array.from({ length: 8 }, async () => {
          for (const { from, name, files } of waiting) {
            const data = await from.read(name);
            for (const file of files) {
              await this.files.write(file, data);
              const far = from === remote && this.store.farVersion(file);
              if (far) this.#came[file] = { local: hash(data), remote: far };
              came++;
            }
          }
        }),
      );
      const failed = work.find((w) => w.status === "rejected");
      if (failed) throw failed.reason;
    }
    if (came) {
      for (const id of ids) await this.store.now(job, id);
      this.changed(true);
    }
    return came;
  }

  save(m: SaveRequest): Promise<Saved> {
    if (typeof m?.save !== "string" || !/^[0-9a-f]{16}$/.test(m.save))
      return Promise.reject(new Refused("the annotation has no valid id"));
    const old = this.store.q("SELECT body FROM annotations WHERE save = ?").get(m.save) as { body: string } | undefined;
    if (old) return Promise.resolve(JSON.parse(old.body)); // the client asked again because it missed the reply
    let work = this.#writing.get(m.save);
    if (!work) this.#writing.set(m.save, (work = this.#save(m).finally(() => this.#writing.delete(m.save))));
    return work;
  }
  async #save(m: SaveRequest): Promise<Saved> {
    // An annotation that waited in a client must not be checked against a job that has changed since.
    const found = await this.store.now(String(m.job), String(m.task));
    if (!found || (!("problem" in found) && found.now.state === "here" && !found.now.task))
      throw new Refused("this task no longer exists");
    if ("problem" in found) throw new Error(found.problem);
    const { head, now } = found;
    if (now.task?.disabled) throw new Refused(`this task is disabled: ${now.task.disabled}`);
    if (now.stale) throw new Refused(required(now.problem));
    if (now.problem) throw new Error(now.problem);
    if (!now.task || !now.material) throw new Error("this task is not downloaded");
    if (now.material !== m.material) throw new Refused("this task has changed. Annotate it again");
    const first = this.store.waiting(head.id, m.task, this.annotator);
    if (first.length) throw new Refused(`this task comes after "${first[0]}", which is not annotated yet`);
    const seen = seenOf(head, now.task, now.files);
    let annotation;
    try {
      annotation = accept(head as Job, now.task, m.annotation);
    } catch (e) {
      throw new Refused((e as Error).message);
    }
    for (const { file } of attachedIn(head.fields, annotation))
      if (!(await this.attached(head.id, file))) throw new Refused(`the added file ${file} is not here`);
    // First what the person saw, so there is never an annotation that nobody can understand later.
    if (!this.store.seen(head.id, m.material))
      await this.#write(`${head.id}/seen/${m.material}.json`, json(seen) + "\n");
    const saved: Saved = {
      save: m.save,
      job: head.id,
      task: m.task,
      material: m.material,
      ...(head.source && { source: head.source }),
      annotator: this.annotator,
      at: new Date().toISOString(),
      ...annotation,
    };
    saved.seal = sealOf(saved);
    await this.#write(`${head.id}/annotations/${Date.parse(saved.at)}-${saved.save}.json`, json(saved) + "\n");
    this.#tell({ type: "saved", saved });
    this.changed(true);
    return saved;
  }

  /**
   * Lets a model on this computer label every task of a job that is not disabled. It goes on where an earlier run with the same model and the
   * same questions stopped. Labels are kept apart from annotations, because an annotation says that a person gave it.
   */
  async label(
    job: string,
    o: { model?: string; name?: string; limit?: number; download?: boolean } = {},
  ): Promise<Labelling> {
    if (this.labelling?.running) throw new Refused("a model is labelling already");
    const head = this.#head(job),
      l: Labelling = { job, model: "", done: 0, total: 0, unable: 0, running: true };
    this.labelling = l;
    this.#stop = false;
    try {
      const labeller = await openLabeller(o.model ?? "apple", this.#o.home, o.name);
      try {
        await this.#label(head, labeller, l, o);
      } finally {
        labeller.close();
      }
    } catch (e) {
      l.error = (e as Error).message;
      throw e;
    } finally {
      l.running = false;
      this.#tell({ type: "labelling", labelling: { ...l } });
      this.changed(true);
    }
    return l;
  }
  stopLabelling() {
    this.#stop = true;
  }
  async #label(
    head: Head,
    labeller: Awaited<ReturnType<typeof openLabeller>>,
    l: Labelling,
    o: { limit?: number; download?: boolean },
  ) {
    const { store } = this,
      job = head.id;
    l.model = labeller.model;
    // Everything that can change a label is in the run's name, so labels made in different ways never mix.
    const made = {
      model: labeller.model,
      instructions: INSTRUCTIONS,
      title: head.title,
      intro: head.intro,
      fields: head.fields,
    };
    const run = `${labeller.model
        .toLowerCase()
        .replace(/[^a-z0-9.]+/g, "-")
        .slice(0, 60)}-${short(json(made), 8)}`,
      at = `${job}/labels/${run}`;
    if (!store.q("SELECT 1 FROM runs WHERE job = ? AND id = ?").get(job, run))
      await this.#write(`${at}/run.json`, json({ id: run, job, at: new Date().toISOString(), ...made }) + "\n");
    const open = `FROM tasks i LEFT JOIN labels l ON l.job = i.job AND l.run = :run AND l.task = i.id
      WHERE i.job = :job AND i.problem IS NULL AND i.disabled IS NULL ${o.download ? "" : "AND i.state = 'here'"}
      AND (l.task IS NULL OR (i.material IS NOT NULL AND l.material <> i.material))`;
    l.total = required(store.q(`SELECT count(*) n ${open}`).get({ run, job })).n as number;
    if (o.limit) l.total = Math.min(l.total, o.limit);
    let batch: string[] = [],
      since = Date.now(),
      from = { pos: -1, id: "" };
    const flush = async () => {
      if (!batch.length) return;
      const text = batch.join("\n") + "\n";
      batch = [];
      since = Date.now();
      await this.#write(`${at}/${Date.now()}-${randomBytes(4).toString("hex")}.jsonl`, text);
    };
    try {
      while (l.done < l.total && !this.#stop) {
        const rows = store
          .q(`SELECT i.pos, i.id ${open} AND (i.pos, i.id) > (:pos, :id) ORDER BY i.pos, i.id LIMIT 100`)
          .all({ run, job, ...from }) as { pos: number; id: string }[];
        if (!rows.length) break;
        from = { ...required(rows.at(-1)) };
        for (const { id } of rows) {
          if (this.#stop || l.done >= l.total) break;
          if (o.download) await this.download(job, [id]);
          const found = await store.now(job, id);
          if (!found || "problem" in found || !found.now.task || !found.now.material) continue;
          const label: Label = { task: id, material: found.now.material };
          try {
            Object.assign(label, await labeller.label(promptFor(head, found.now.task, this.#o.folder)));
          } catch (e) {
            if (!(e instanceof Unable)) throw e;
            label.error = e.message;
            l.unable++;
          }
          batch.push(json(label));
          l.done++;
          if (batch.length >= 100 || Date.now() - since > 5000) await flush();
          this.#tell({ type: "labelling", labelling: { ...l } });
        }
      }
    } finally {
      await flush();
    }
  }

  /** Picks the tasks a person checks, so their annotations can correct all labels of a model. */
  async audit(
    job: string,
    o: { budget?: number; question?: string; run?: string; seed?: string } = {},
  ): Promise<Audit> {
    const head = this.#head(job),
      { store } = this,
      choices = head.fields.filter((f) => f.type === "choice"),
      field = o.question ? choices.find((f) => f.key === o.question) : choices[0],
      budget = o.budget ?? 100;
    if (!field)
      throw new Refused(
        o.question ? `${job} has no choice question "${o.question}"` : "an audit needs a choice question",
      );
    if (!Number.isInteger(budget) || budget < 10) throw new Refused("the budget must be a whole number of 10 or more");
    const run = store
      .q(`SELECT id, body FROM runs WHERE job = ? ${o.run ? "AND id = ?" : ""} ORDER BY at DESC LIMIT 1`)
      .get(...(o.run ? [job, o.run] : [job])) as { id: string; body: string } | undefined;
    if (!run) throw new Refused("no model has labelled this job. Run annotate label first");

    const tasks: { task: string; material: string; value: string }[] = [],
      sure: number[] = [],
      said: Record<string, number> = {};
    const labels = store.db.prepare(`SELECT l.body FROM labels l JOIN tasks i ON i.job = l.job AND i.id = l.task
      WHERE l.job = ? AND l.run = ? AND i.problem IS NULL AND i.disabled IS NULL AND (i.material IS NULL OR i.material = l.material)`);
    for (const { body } of labels.iterate(job, run.id) as Iterable<{ body: string }>) {
      const l = JSON.parse(body) as Label,
        // Tasks the model could not label stay in. Leaving them out would hide what it is bad at.
        value = typeof l.values?.[field.key] === "string" ? (l.values[field.key] as string) : "";
      tasks.push({ task: l.task, material: l.material, value });
      sure.push(value ? (l.confidence?.[field.key] ?? 0) : 0);
      if (value) said[value] = (said[value] ?? 0) + 1;
    }
    if (!tasks.length)
      throw new Refused("the labels are for disabled tasks, or older versions of the tasks. Run annotate label again");
    const chance = chances(Float64Array.from(sure), budget),
      seed = o.seed ?? randomBytes(8).toString("hex"),
      order = new Map<string, number>();
    const picks: Pick[] = tasks
      .map((i, n) => ({ ...i, chance: chance[n] }))
      .filter((p) => draw(seed, p.task) < p.chance);
    for (const p of picks) order.set(p.task, draw(`${seed} order`, p.task));
    // Mixed, so the place in the list does not give away how sure the model was.
    picks.sort((a, b) => required(order.get(a.task)) - required(order.get(b.task)));
    const at = new Date().toISOString(),
      id = `${at.slice(0, 16).replace(/[-:]/g, "").replace("T", "-")}-${seed.slice(0, 4)}`;
    const audit: Audit = {
      id,
      job,
      question: field.key,
      run: run.id,
      model: (JSON.parse(run.body) as { model: string }).model,
      at,
      budget,
      seed,
      tasks: tasks.length,
      said,
      picks,
    };
    await this.#write(`${job}/audits/${id}.json`, json(audit) + "\n");
    this.changed(true);
    return audit;
  }

  /** Makes a task of every step in the traces of agents. Doing it again changes nothing, and new runs are added. */
  async import(
    job: string,
    files: TraceFile[],
    o: { title?: string; questions?: unknown; steps?: Kind[]; limit?: number } = {},
  ): Promise<Imported> {
    if (!JOB_ID.test(job)) throw new Refused("a job's name has only small letters, digits and dashes");
    const unknown: string[] = [],
      { runs, passed } = await readTraces(files, (name) => unknown.push(name));
    if (!runs.length)
      throw new Refused(`no steps found${unknown.length ? `. These are no traces: ${unknown.join(", ")}` : ""}`);
    const at = `${job}/job.json`,
      old =
        (await this.files.stat(at)) &&
        (JSON.parse(Buffer.from(await this.files.read(at)).toString()) as Job & { items?: Task[] });
    if (old && (old.tasks || old.items))
      throw new Refused(`${job} has its tasks in job.json. Import into a job of its own`);
    if (old && (o.questions || o.title))
      throw new Refused(`${job} is there already, with its questions and its title. Change them in ${at}`);
    const given = Array.isArray(o.questions) ? { fields: o.questions } : (o.questions as object | undefined);
    const head: Job = old ?? { ...STEPS, ...given, id: job, ...(o.title && { title: o.title }) };
    let tasks = runs.flatMap((run) =>
      run.steps.flatMap((s, n) => (!o.steps || o.steps.includes(s.kind) ? [{ run, n, id: `${run.id}/${n}` }] : [])),
    );
    if (!tasks.length) throw new Refused("there are no steps of this kind");
    if (o.limit !== undefined && tasks.length > o.limit) {
      // By chance, but the same ones every time.
      const by = new Map(tasks.map((t) => [t, draw(job, t.id)]));
      tasks = tasks.sort((a, b) => required(by.get(a)) - required(by.get(b))).slice(0, o.limit);
    }
    const there = new Set((head.categories ?? []).map((c: { id: string }) => c.id)),
      used = new Set(tasks.map((t) => t.run)),
      added = runs
        .filter((r) => used.has(r) && !there.has(r.id))
        .map((r) => ({ id: r.id, title: line(r.asked) || r.id })),
      next = { ...head, categories: [...(head.categories ?? []), ...added] },
      wrong = mistakes(next);
    if (!wrong.length) {
      const first = taskOf(tasks[0].run, tasks[0].n);
      wrong.push(...readTask(next, first.id, first).found);
    }
    if (wrong.length) throw new Refused(wrong.join("; "));
    // The index reads these files like any others that somebody wrote.
    const put = async (file: string, text: string) => {
      const data = Buffer.from(text);
      await this.files.write(file, data);
      this.#share(file, data);
    };
    // Whoever waits for the job must never find it without tasks, or a task without its category.
    const write = async () => {
      if (added.length) await put(at, `${JSON.stringify(next, null, 2)}\n`);
    };
    if (old) await write();
    for (let from = 0; from < tasks.length; from += 100)
      await Promise.all(
        tasks.slice(from, from + 100).map(async ({ run, n }) => {
          const { id, ...task } = taskOf(run, n),
            file = `${job}/tasks/${id}.json`,
            now = (await this.files.stat(file)) && Buffer.from(await this.files.read(file)).toString();
          // Where the task belongs, how it stands to others, and whether it is off, is up to whoever keeps the job.
          const { category, relations, disabled } = now ? (JSON.parse(now) as Partial<Task>) : {},
            kept = { ...(category && { category }), ...(relations && { relations }), ...(disabled && { disabled }) },
            data = `${JSON.stringify({ ...task, ...kept }, null, 2)}\n`;
          if (now !== data) await put(file, data);
        }),
      );
    if (!old) await write();
    await this.refresh();
    const steps = runs.reduce((sum, r) => sum + r.steps.length, 0);
    return { job, runs: runs.length, steps, tasks: tasks.length, passed, unknown };
  }

  /** How far the people who annotated a job agree, two by two. Only what counts now is compared. */
  agreement(job: string): Agreement {
    const head = this.#head(job),
      by = new Map<string, Map<string, Saved>>();
    for (const s of this.store.current(job)) {
      if (!by.has(s.annotator)) by.set(s.annotator, new Map());
      required(by.get(s.annotator)).set(s.task, s);
    }
    const names = [...by.keys()].sort(),
      pairs: Agreement["pairs"] = [];
    for (const [n, a] of names.entries())
      for (const b of names.slice(n + 1)) {
        const both = [...required(by.get(a)).values()].flatMap((x) => {
          const y = required(by.get(b)).get(x.task);
          return y ? [[x, y] as const] : [];
        });
        const compare = (f: Field, option: string | undefined, word: (s: Saved) => string): AgreementOn[] => {
          const said = both.map(([x, y]) => ({ task: x.task, a: word(x), b: word(y) })),
            found = agreed(said.map((s) => [s.a, s.b]));
          if (!found) return [];
          const different = said.filter((s) => s.a !== s.b);
          return [{ question: f.key, ask: f.ask, ...(option !== undefined && { option }), ...found, different }];
        };
        const on = head.fields.flatMap((f) => {
          if (f.type === "choice") return compare(f, undefined, (s) => String(s.values[f.key] ?? ""));
          if (f.type !== "flags") return [];
          const options = new Set(both.flat().flatMap((s) => taken(s.values[f.key])));
          for (const o of f.options ?? []) options.add(o.value);
          return [...options].flatMap((o) => compare(f, o, (s) => (taken(s.values[f.key]).includes(o) ? "yes" : "no")));
        });
        if (both.length) pairs.push({ a, b, tasks: both.length, on });
      }
    return {
      job,
      annotators: Object.fromEntries(names.map((n) => [n, required(by.get(n)).size])),
      pairs,
      left: head.fields.filter((f) => f.type !== "choice" && f.type !== "flags").map((f) => f.key),
    };
  }

  /** What a person's annotations to an audit say about all labels. */
  report(job: string, id?: string, annotator = this.annotator): Report {
    const { store } = this,
      head = this.#head(job);
    const row = store
      .q(`SELECT body FROM audits WHERE job = ? ${id ? "AND id = ?" : ""} ORDER BY at DESC LIMIT 1`)
      .get(...(id ? [job, id] : [job])) as { body: string } | undefined;
    if (!row) throw new Refused(id ? `there is no audit ${id}` : `${job} has no audit. Run annotate audit first`);
    const a = JSON.parse(row.body) as Audit,
      field = head.fields.find((f) => f.key === a.question);
    if (!field) throw new Refused(`the question "${a.question}" is no longer in ${job}`);
    let changed = 0,
      disabled = 0;
    const annotations = a.picks.map((p) => {
      const now = store.q("SELECT material, disabled FROM tasks WHERE job = ? AND id = ?").get(job, p.task) as
          { material: string | null; disabled: string | null } | undefined,
        given = store.annotationsTo(job, p.task, annotator, p.material);
      if (!now || (now.material && now.material !== p.material)) changed++;
      else if (now.disabled !== null && !given.length) disabled++;
      return given;
    });
    const annotated = annotations.filter((x) => x.length).length,
      complete = !changed && !disabled && annotated === a.picks.length;
    // Annotations may be corrected until the last one is in. After that the report can be read, and a person who knows what
    // the model said is no longer independent of it.
    const end = annotations.reduce((t, x) => (x[0] && x[0].at > t ? x[0].at : t), "");
    const pairs = !complete
      ? []
      : a.picks.map((p, n) => ({
          ...p,
          person: String(required(annotations[n].findLast((x) => x.at <= end)).values[a.question]),
        }));
    const names = new Map((field.options ?? []).map((o) => [o.value, o.label]));
    const values = new Set([
      ...(field.options ?? []).map((o) => o.value),
      ...Object.keys(a.said),
      ...pairs.map((p) => p.person),
    ]);
    const share = (is: (p: (typeof pairs)[0]) => boolean, said?: string) =>
      estimate(
        a.tasks,
        said === undefined ? 0 : (a.said[said] ?? 0),
        pairs.map((p) => ({ said: said !== undefined && p.value === said, is: is(p), chance: p.chance })),
      );
    const wrong = new Map<string, Report["mistakes"][0]>();
    for (const p of pairs)
      if (p.person !== p.value) {
        const key = json([p.value, p.person]),
          m = wrong.get(key) ?? { model: p.value || null, person: p.person, count: 0, tasks: [] };
        m.count++;
        m.tasks.push(p.task);
        wrong.set(key, m);
      }
    return {
      job,
      audit: a.id,
      question: a.question,
      ask: field.ask,
      model: a.model,
      annotator,
      tasks: a.tasks,
      picked: a.picks.length,
      annotated,
      changed,
      disabled,
      complete,
      agreement: complete ? share((p) => p.person === p.value) : null,
      values: complete
        ? [...values].map((value) => ({
            value,
            label: names.get(value) ?? value,
            model: (a.said[value] ?? 0) / a.tasks,
            estimate: share((p) => p.person === value, value),
          }))
        : [],
      mistakes: [...wrong.values()].sort((x, y) => y.count - x.count),
    };
  }

  static async open(o: BackendOptions) {
    await mkdir(o.home, { recursive: true });
    return new Backend(o);
  }
}
