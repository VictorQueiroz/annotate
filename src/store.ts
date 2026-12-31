import { required } from "./required.ts";
// An index of the folder in SQLite. It lets a job have millions of tasks: a list shows one page of them, and a new scan
// reads only what changed. The files are the truth. The index can be deleted at any time and is then built again.
import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { flat, modern, modernPart, type Job, type Relation, type Saved, type Seen, type Task } from "./jobs.ts";
import { isRead, material, sealOf, taskIn } from "./layout.ts";
import { hashOf, parsePointer, pointerIn, split, type Folder, type Pointer, type Storage } from "./storage.ts";
import { JOB_ID, mistakes, readTask, safePath, relationMistakes } from "./validate.ts";

const VERSION = 4;
const TABLES = `
  CREATE TABLE dirs(dir TEXT PRIMARY KEY) WITHOUT ROWID;
  -- the versions of a file in the two storages, null where a storage does not have it
  CREATE TABLE files(dir TEXT, name TEXT, near TEXT, far TEXT, PRIMARY KEY(dir, name)) WITHOUT ROWID;
  CREATE TABLE jobs(id TEXT PRIMARY KEY, stamp TEXT, head TEXT, filed INT, problems TEXT) WITHOUT ROWID;
  -- fresh is 0 until the task and its files were read
  CREATE TABLE tasks(job TEXT, id TEXT, pos INT, title TEXT, body TEXT, material TEXT, problem TEXT,
    state TEXT NOT NULL DEFAULT 'here', fresh INT NOT NULL DEFAULT 0, category TEXT, file TEXT, disabled TEXT,
    PRIMARY KEY(job, id)) WITHOUT ROWID;
  CREATE INDEX task_order ON tasks(job, pos, id, category, disabled);
  CREATE INDEX turned_off ON tasks(job, id) WHERE disabled IS NOT NULL;
  CREATE INDEX by_category ON tasks(job, category) WHERE category IS NOT NULL;
  CREATE INDEX unread ON tasks(job, id) WHERE fresh = 0;
  CREATE INDEX bad ON tasks(job, id) WHERE problem IS NOT NULL;
  -- which task needs which file
  CREATE TABLE uses(job TEXT, file TEXT, task TEXT, PRIMARY KEY(job, file, task)) WITHOUT ROWID;
  CREATE INDEX uses_task ON uses(job, task);
  CREATE TABLE relations(job TEXT, task TEXT, kind TEXT, other TEXT, word TEXT, PRIMARY KEY(job, task, kind, other)) WITHOUT ROWID;
  CREATE INDEX relation_back ON relations(job, other);
  CREATE TABLE annotations(save TEXT PRIMARY KEY, file TEXT, job TEXT, task TEXT, annotator TEXT, material TEXT, at TEXT,
    body TEXT) WITHOUT ROWID;
  CREATE INDEX annotation_task ON annotations(job, task, annotator, at);
  CREATE INDEX annotation_by ON annotations(job, annotator, task);
  CREATE INDEX annotation_file ON annotations(file);
  CREATE TABLE seen(job TEXT, material TEXT, body TEXT, PRIMARY KEY(job, material)) WITHOUT ROWID;
  CREATE TABLE runs(job TEXT, id TEXT, at TEXT, body TEXT, PRIMARY KEY(job, id)) WITHOUT ROWID;
  CREATE TABLE labels(job TEXT, run TEXT, task TEXT, material TEXT, body TEXT, PRIMARY KEY(job, run, task)) WITHOUT ROWID;
  CREATE TABLE audits(job TEXT, id TEXT, at TEXT, body TEXT, PRIMARY KEY(job, id)) WITHOUT ROWID;
  CREATE TABLE picks(job TEXT, audit TEXT, n INT, task TEXT, PRIMARY KEY(job, audit, n)) WITHOUT ROWID;
  CREATE INDEX pick_task ON picks(job, audit, task);
  CREATE TABLE problems(file TEXT PRIMARY KEY, text TEXT) WITHOUT ROWID;`;

export type State = "here" | "lfs" | "remote";
export type TaskRow = {
  id: string;
  title: string | null;
  body: string | null;
  category: string | null;
  material: string | null;
  problem: string | null;
  /** Why it is disabled. */
  disabled: string | null;
  /** Whether everything the task shows is on this computer, or waits in Git LFS or in the remote. */
  state: State;
  annotated: number;
  /** The annotator annotated it, for what it is now or for what it was. */
  given: number;
};
export interface Scope {
  /** Only the tasks of an audit, in its order. */
  audit?: string;
  /** Disabled tasks are only in "all" and "disabled". An audit keeps annotated ones, because they were picked by chance. */
  show?: "all" | "enabled" | "open" | "annotated" | "changed" | "disabled";
  search?: string;
  /** Only the tasks of this category and its sub-categories. */
  category?: string;
  annotator: string;
}
type Head = Omit<Job, "tasks">;
const json = JSON.stringify;
const pause = () => new Promise((done) => setImmediate(done));

/** Tasks whose own file was read. The others do not depend on anything here. */
const NEAR = "NOT (state = 'remote' AND title IS NULL)";
/** An annotation counts for the material the person saw. While the task is not here, its material is not known. */
const COUNTS = "(i.material IS NULL OR a.material = i.material)";
const ANNOTATED = `SELECT a.task FROM annotations a CROSS JOIN tasks i ON i.job = a.job AND i.id = a.task
  WHERE a.job = :job AND a.annotator = :annotator AND ${COUNTS}`;

/** The other tasks that have to come first are annotated or disabled. */
const FREE = `NOT EXISTS (SELECT 1 FROM relations r JOIN tasks o ON o.job = r.job AND o.id = r.other
  WHERE r.job = i.job AND r.task = i.id AND r.kind = 'after' AND o.disabled IS NULL AND r.other NOT IN (${ANNOTATED}))`;

export class Store {
  readonly files: Storage;
  readonly db: DatabaseSync;
  /** Goes up with every change that a client may want to show. */
  revision = 1;
  #ready = new Map<string, StatementSync>();
  #last: Promise<unknown> = Promise.resolve();
  #foreign = 0;

  /** `files` is where the tasks are read. `name` tells its index apart from others in `home`. */
  constructor(files: Storage, name: string, home: string) {
    this.files = files;
    const at = join(home, "index", `${createHash("sha256").update(name).digest("hex").slice(0, 16)}.db`);
    mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
    const open = () => {
      const db = new DatabaseSync(at);
      db.exec("PRAGMA busy_timeout = 20000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
      db.exec("BEGIN IMMEDIATE");
      const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
      if (user_version && user_version !== VERSION) {
        db.exec("ROLLBACK");
        db.close();
        throw new Error("another version");
      }
      if (!user_version) db.exec(`${TABLES}; PRAGMA user_version = ${VERSION}`);
      db.exec("COMMIT");
      return db;
    };
    try {
      this.db = open();
    } catch {
      for (const end of ["", "-wal", "-shm"]) rmSync(at + end, { force: true });
      this.db = open();
    }
    this.#foreign = this.#outside();
  }
  close() {
    this.db.close();
  }
  q(sql: string): StatementSync {
    let made = this.#ready.get(sql);
    if (!made) this.#ready.set(sql, (made = this.db.prepare(sql)));
    return made;
  }
  /** Runs changes as one. Nothing inside may wait. */
  all(change: () => void) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      change();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  #outside = () => (this.db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;

  /** One scan at a time. */
  #queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#last.then(work);
    this.#last = next.catch(() => {});
    return next;
  }
  /** Finds new, changed and removed files. Returns whether anything changed. Tasks are read later, by `read`. */
  scan(): Promise<boolean> {
    return this.#queue(async () => {
      const before = this.revision,
        foreign = this.#outside();
      if (foreign !== this.#foreign) this.revision++; // another command wrote to the index
      this.#foreign = foreign;
      const seen = new Set<string>();
      for await (const { dir, files } of this.files.list()) {
        const job = dir.split("/")[0];
        if (!JOB_ID.test(job)) continue;
        seen.add(dir);
        await this.#compare(dir, files, "near");
      }
      // Folders that are gone. A folder that only the other storage has stays.
      for (const { dir } of this.q("SELECT dir FROM dirs").all() as { dir: string }[])
        if (!seen.has(dir)) await this.#compare(dir, [], "near");
      for (const { id } of this.q("SELECT id FROM jobs").all() as { id: string }[])
        if (!this.q("SELECT 1 FROM files WHERE dir = ? AND name = 'job.json' AND near IS NOT NULL").get(id))
          this.#dropJob(id);
      return this.revision !== before;
    });
  }
  /** Tells the index what the storage elsewhere has. Files that are not here can be opened later. */
  far(folders: Iterable<Folder>) {
    return this.#queue(async () => {
      const seen = new Set<string>();
      // In order, so the database writes one page after the other.
      for (const { dir, files } of [...folders].sort((a, b) => (a.dir < b.dir ? -1 : 1))) {
        seen.add(dir);
        await this.#compare(
          dir,
          files.sort((a, b) => (a.name < b.name ? -1 : 1)),
          "far",
        );
      }
      for (const { dir } of this.q("SELECT dir FROM dirs").all() as { dir: string }[])
        if (!seen.has(dir)) await this.#compare(dir, [], "far");
    });
  }
  #work = 0;
  /** Compares one folder of a storage with the index. */
  async #compare(dir: string, files: Folder["files"], side: "near" | "far") {
    type Known = { name: string; near: string | null; far: string | null };
    const known = new Map(
      (this.q("SELECT name, near, far FROM files WHERE dir = ?").all(dir) as Known[]).map((f) => [f.name, f]),
    );
    if (!files.length && !known.size) {
      this.q("DELETE FROM dirs WHERE dir = ?").run(dir);
      return;
    }
    const near = side === "near",
      other = near ? "far" : "near",
      job = dir.split("/")[0],
      put = this.q(`INSERT INTO files(dir, name, ${side}) VALUES(?, ?, ?)
        ON CONFLICT DO UPDATE SET ${side} = excluded.${side}`),
      changed = files.filter((f) => known.get(f.name)?.[side] !== f.version),
      many = near ? 500 : 5000;
    for (let from = 0; from < changed.length; from += many) {
      const part = changed.slice(from, from + many);
      const texts = await Promise.all(
        part.map(async (f) => {
          if (!near || !isRead(`${dir}/${f.name}`)) return null;
          const data = await this.files.read(`${dir}/${f.name}`).catch(() => undefined);
          return data && Buffer.from(data).toString();
        }),
      );
      this.#listed++;
      this.revision++;
      this.all(() => {
        this.q("INSERT OR IGNORE INTO dirs VALUES(?)").run(dir);
        part.forEach((f, n) => {
          if (texts[n] === undefined) return; // it was removed just now
          put.run(dir, f.name, f.version);
          if (texts[n] !== null) this.#added(job, `${dir}/${f.name}`, texts[n]);
          else if (near || !known.has(f.name)) this.#touched(dir, f.name, near);
        });
      });
      await pause();
      if (near && dir === job && part.some((f) => f.name === "job.json")) await this.#loadJob(job);
    }
    const there = new Set(files.map((f) => f.name)),
      gone = [...known.values()].filter((f) => f[side] !== null && !there.has(f.name));
    if (gone.length) {
      this.#listed++;
      this.revision++;
      this.all(() => {
        for (const f of gone) {
          if (f[other]) this.q(`UPDATE files SET ${side} = NULL WHERE dir = ? AND name = ?`).run(dir, f.name);
          else this.q("DELETE FROM files WHERE dir = ? AND name = ?").run(dir, f.name);
          if (near || !f.near) this.#removed(job, dir, f.name, !!f[other]);
        }
      });
    }
    if ((this.#work += files.length) > 5000) {
      this.#work = 0;
      await pause();
    }
  }
  /** A file that tasks may need is new or changed. */
  #touched(dir: string, name: string, near: boolean) {
    const [job, ...rest] = `${dir}/${name}`.split("/") as [string, ...string[]],
      file = rest.join("/");
    if (file === "job.json") return;
    const id = taskIn(file);
    if (id) {
      // The old name of the folder gives way when a task has a file in both.
      const old = this.q("SELECT file FROM tasks WHERE job = ? AND id = ?").get(job, id)?.file as string | undefined;
      if (old && old !== file && old.startsWith("tasks/")) return;
      if (!near) {
        this.q("INSERT OR IGNORE INTO tasks(job, id, pos, state, fresh, file) VALUES(?, ?, 0, 'remote', 1, ?)").run(
          job,
          id,
          file,
        );
        return;
      }
      this.q(
        "INSERT INTO tasks(job, id, pos, file) VALUES(?, ?, 0, ?) ON CONFLICT DO UPDATE SET fresh = 0, file = excluded.file",
      ).run(job, id, file);
    }
    this.#touchedBy(job, file);
  }
  #removed(job: string, dir: string, name: string, elsewhere: boolean) {
    const file = `${dir}/${name}`,
      own = file.slice(job.length + 1),
      kind = isRead(file) ? own.split("/")[0] : undefined;
    this.q("DELETE FROM problems WHERE file = ?").run(file);
    if (kind === "annotations" || kind === "answers") this.q("DELETE FROM annotations WHERE file = ?").run(file);
    else if (kind === "seen") this.q("DELETE FROM seen WHERE job = ? AND material = ?").run(job, name.slice(0, -5));
    else if (kind === "audits") {
      const id = name.replace(/\.json$/, "");
      this.q("DELETE FROM audits WHERE job = ? AND id = ?").run(job, id);
      this.q("DELETE FROM picks WHERE job = ? AND audit = ?").run(job, id);
    } else if (kind === "labels") {
      // Which labels were in the file is not known any more, so the run is read again.
      const run = dir.split("/")[2] ?? "";
      this.q("DELETE FROM labels WHERE job = ? AND run = ?").run(job, run);
      this.q("DELETE FROM runs WHERE job = ? AND id = ?").run(job, run);
      this.q("DELETE FROM files WHERE dir = ?").run(dir);
    } else {
      const id = taskIn(own);
      if (id && !elsewhere && this.q("SELECT 1 FROM tasks WHERE job = ? AND id = ? AND file = ?").get(job, id, own))
        this.#dropTask(job, id);
      this.#touchedBy(job, own);
    }
  }
  #touchedBy(job: string, file: string) {
    this.q("UPDATE tasks SET fresh = 0 WHERE job = ? AND id IN (SELECT task FROM uses WHERE job = ? AND file = ?)").run(
      job,
      job,
      file,
    );
  }
  #dropTask(job: string, id: string) {
    this.q("DELETE FROM tasks WHERE job = ? AND id = ?").run(job, id);
    this.q("DELETE FROM uses WHERE job = ? AND task = ?").run(job, id);
    this.q("DELETE FROM relations WHERE job = ? AND task = ?").run(job, id);
  }
  #dropJob(id: string) {
    this.revision++;
    this.all(() => {
      this.q("DELETE FROM jobs WHERE id = ?").run(id);
      this.q("DELETE FROM problems WHERE file = ?").run(`${id}/job.json`);
      this.q("UPDATE tasks SET fresh = 0 WHERE job = ? AND body IS NULL").run(id);
      this.q("DELETE FROM uses WHERE job = ?").run(id);
      this.q("DELETE FROM relations WHERE job = ?").run(id);
      this.q("DELETE FROM tasks WHERE job = ? AND body IS NOT NULL").run(id);
    });
  }
  /** Takes in a file that is only ever added. */
  #added(job: string, file: string, text: string) {
    const kind = file.split("/")[1];
    try {
      if (kind === "annotations" || kind === "answers") {
        // Nobody may be shown words that the person did not say.
        this.q("DELETE FROM annotations WHERE file = ?").run(file);
        const raw = JSON.parse(text) as Saved;
        if (raw?.seal !== undefined && raw.seal !== sealOf(raw))
          throw new Error("was changed after the person saved it");
        const s: Saved = modernPart(raw);
        if (!s?.save || !s.task || !s.at || !s.values || s.job !== job)
          throw new Error("is not an annotation to this job");
        this.#putAnnotation(s, file);
      } else if (kind === "seen") {
        const s = JSON.parse(text) as Seen,
          name = split(file).name.slice(0, -5);
        this.q("DELETE FROM seen WHERE job = ? AND material = ?").run(job, name);
        if (material(s, s.task, s.files) !== name) throw new Error("was changed after it was written");
        this.q("INSERT INTO seen VALUES(?, ?, ?)").run(job, name, text);
      } else if (kind === "audits") {
        const a = JSON.parse(text) as import("./backend.ts").Audit & { items?: number };
        if (a?.job !== job || !Array.isArray(a.picks)) throw new Error("is not an audit of this job");
        const now = json({ ...a, tasks: a.tasks ?? a.items, picks: a.picks.map(modernPart) });
        this.q("INSERT OR REPLACE INTO audits VALUES(?, ?, ?, ?)").run(job, a.id, a.at, now);
        a.picks
          .map(modernPart)
          .forEach((p: { task: string }, n: number) =>
            this.q("INSERT OR REPLACE INTO picks VALUES(?, ?, ?, ?)").run(job, a.id, n, p.task),
          );
      } else {
        const [, , run, name] = file.split("/") as [string, string, string, string?];
        if (name === "run.json")
          this.q("INSERT OR REPLACE INTO runs VALUES(?, ?, ?, ?)").run(
            job,
            run,
            (JSON.parse(text) as { at: string }).at,
            text,
          );
        else if (name?.endsWith(".jsonl"))
          for (const line of text.split("\n"))
            if (line) {
              const l = modernPart(JSON.parse(line) as { task: string; material: string });
              this.q("INSERT OR REPLACE INTO labels VALUES(?, ?, ?, ?, ?)").run(job, run, l.task, l.material, json(l));
            }
      }
      this.q("DELETE FROM problems WHERE file = ?").run(file);
    } catch (e) {
      this.q("INSERT OR REPLACE INTO problems VALUES(?, ?)").run(file, json([(e as Error).message]));
    }
  }
  #putAnnotation(s: Saved, file: string) {
    this.q("INSERT OR REPLACE INTO annotations VALUES(?, ?, ?, ?, ?, ?, ?, ?)").run(
      s.save,
      file,
      s.job,
      s.task,
      s.annotator,
      s.material,
      s.at,
      json(s),
    );
  }
  /** Writes a file that is only ever added, and notes it without waiting for the next scan. */
  async write(file: string, text: string) {
    const version = await this.files.write(file, Buffer.from(text)),
      { dir, name } = split(file);
    this.revision++;
    this.all(() => {
      this.q("INSERT OR IGNORE INTO dirs VALUES(?)").run(dir);
      this.q("INSERT INTO files(dir, name, near) VALUES(?, ?, ?) ON CONFLICT DO UPDATE SET near = excluded.near").run(
        dir,
        name,
        version,
      );
      this.#added(dir.split("/")[0], file, text);
    });
  }
  /** The version of a file in the other storage, if it has the file. */
  farVersion(file: string): string | undefined {
    const { dir, name } = split(file);
    const row = this.q("SELECT far FROM files WHERE dir = ? AND name = ?").get(dir, name);
    return (row?.far as string | null) ?? undefined;
  }

  async #loadJob(id: string) {
    this.#listed++;
    const file = `${id}/job.json`;
    let job: Job | undefined, problems: string[];
    const stamp = (await this.files.stat(file))?.version;
    if (!stamp) return; // it was removed just now
    try {
      job = modern(JSON.parse(Buffer.from(await this.files.read(file)).toString())) as Job;
      problems = mistakes(job);
      if (!problems.length && job.id !== id) problems = ["job.id must be the name of its folder"];
    } catch (e) {
      problems = [(e as Error).message];
    }
    this.revision++;
    if (!job || problems.length)
      return this.all(() => {
        this.q("INSERT OR REPLACE INTO jobs VALUES(?, ?, NULL, 0, ?)").run(id, stamp, json(problems));
        this.q("INSERT OR REPLACE INTO problems VALUES(?, ?)").run(file, json(problems));
      });
    const { tasks, ...head } = job;
    this.all(() => {
      const old = this.q("SELECT head FROM jobs WHERE id = ?").get(id) as { head: string | null } | undefined;
      this.q("DELETE FROM problems WHERE file = ?").run(file);
      this.q("INSERT OR REPLACE INTO jobs VALUES(?, ?, ?, ?, NULL)").run(id, stamp, json(head), tasks ? 0 : 1);
      if (!tasks) {
        this.q("DELETE FROM tasks WHERE job = ? AND body IS NOT NULL").run(id);
        if (old?.head !== json(head)) this.q(`UPDATE tasks SET fresh = 0 WHERE job = ? AND ${NEAR}`).run(id);
        return;
      }
      this.q("DELETE FROM tasks WHERE job = ?").run(id);
      this.q("DELETE FROM uses WHERE job = ?").run(id);
      this.q("DELETE FROM relations WHERE job = ?").run(id);
      const rank = ranks(head),
        sorted = tasks.toSorted((a, b) => rank(a) - rank(b));
      const put = this.q(
          "INSERT INTO tasks(job, id, pos, title, body, category, disabled) VALUES(?, ?, ?, ?, ?, ?, ?)",
        ),
        use = this.q("INSERT OR IGNORE INTO uses VALUES(?, ?, ?)");
      sorted.forEach((i, n) => {
        put.run(id, i.id, n, titleOf(i), json(i), i.category ?? null, i.disabled ?? null);
        this.#relate(id, i);
        for (const m of i.media ?? []) use.run(id, m.file, i.id);
      });
    });
  }

  /** Reads tasks that are new or changed. Returns how many it read, 0 when all are known. */
  async read(most = 200): Promise<number> {
    await pause(); // so requests are answered between the parts
    const rows = this.q(
      `SELECT i.job, i.id, i.body FROM tasks i JOIN jobs j ON j.id = i.job AND j.head IS NOT NULL WHERE fresh = 0 LIMIT ?`,
    ).all(most) as { job: string; id: string; body: string | null }[];
    if (!rows.length) return 0;
    const heads = new Map<string, Head>(),
      done: { job: string; id: string; now: Read }[] = [];
    for (const { job } of rows) if (!heads.has(job)) heads.set(job, required(this.head(job)));
    const waiting = rows.values();
    await Promise.all(
      Array.from({ length: 32 }, async () => {
        for (const r of waiting)
          done.push({ job: r.job, id: r.id, now: await this.look(required(heads.get(r.job)), r.id, r.body) });
      }),
    );
    this.all(() => done.forEach((d) => this.#keep(required(heads.get(d.job)), d.id, d.now)));
    this.#listed++;
    this.revision++;
    return rows.length;
  }
  #relate(job: string, t: Task) {
    this.q("DELETE FROM relations WHERE job = ? AND task = ?").run(job, t.id);
    for (const r of t.relations ?? [])
      this.q("INSERT OR IGNORE INTO relations VALUES(?, ?, ?, ?, ?)").run(job, t.id, r.kind, r.task, r.as ?? null);
  }
  #keep(head: Head, id: string, r: Read) {
    const job = head.id;
    this.q(
      "UPDATE tasks SET fresh = 1, title = coalesce(?, title), material = ?, problem = ?, state = ? WHERE job = ? AND id = ?",
    ).run(r.task ? titleOf(r.task) : null, r.material, r.problem, r.state, job, id);
    if (!r.task) return;
    this.#relate(job, r.task);
    // Tasks with files of their own are in the order of the categories, and then of their names.
    this.q("UPDATE tasks SET category = ?, disabled = ?, pos = iif(body IS NULL, ?, pos) WHERE job = ? AND id = ?").run(
      r.task.category ?? null,
      r.task.disabled ?? null,
      ranks(head)(r.task),
      job,
      id,
    );
    this.q("DELETE FROM uses WHERE job = ? AND task = ?").run(job, id);
    for (const m of r.task.media ?? []) this.q("INSERT OR IGNORE INTO uses VALUES(?, ?, ?)").run(job, m.file, id);
  }
  /** Reads one task from the disk as it is right now. */
  async look(head: Head, id: string, body: string | null): Promise<Read> {
    const out: Read = { material: null, files: [], problem: null, state: "here", missing: [] };
    const { files } = this,
      at = (file: string) => `${head.id}/${file}`;
    const need = async (file: string): Promise<boolean> => {
      const found = await files.stat(at(file));
      if (found) {
        const p = await pointerIn(files, at(file), found.size);
        if (p) out.missing.push({ file, pointer: p });
        return true;
      }
      if (this.farVersion(at(file)) !== undefined) out.missing.push({ file });
      else out.problem ??= `task "${id}": the file ${file} is missing`;
      return false;
    };
    const settle = () => {
      if (out.missing.length) out.state = out.missing.some((m) => !m.pointer) ? "remote" : "lfs";
      return out;
    };
    if (body) out.task = JSON.parse(body) as Task;
    else {
      const file =
        (this.q("SELECT file FROM tasks WHERE job = ? AND id = ?").get(head.id, id)?.file as string | undefined) ??
        `tasks/${id}.json`;
      try {
        const text = Buffer.from(await files.read(at(file))).toString(),
          p = parsePointer(text);
        if (p) {
          out.missing.push({ file, pointer: p });
          return settle();
        }
        const { task, found } = readTask(head as Job, id, JSON.parse(text));
        out.task = task;
        if (found.length) out.problem = found.join("; ");
      } catch (e) {
        if (!(await files.stat(at(file)))) await need(file);
        else out.problem = `task "${id}": ${(e as Error).message}`;
        return settle();
      }
      if (out.problem) return settle();
    }
    const media = out.task.media ?? [];
    for (const m of media) {
      if (!(await need(m.file))) continue;
      const hash = await hashOf(files, at(m.file));
      out.files.push(hash);
      if (m.sha256 && m.sha256 !== hash) {
        out.problem ??= `task "${id}": ${m.file} is not the file this task was made for`;
        out.stale = true;
      }
    }
    if (!out.problem && out.files.length === media.length) out.material = material(head, out.task, out.files);
    return settle();
  }

  /** The job as it is on the disk right now, and what a person would see for a task. */
  now(job: string, id: string): Promise<{ head: Head; now: Read } | { problem: string } | undefined> {
    return this.#queue(async () => {
      const known = this.q("SELECT stamp FROM jobs WHERE id = ?").get(job) as { stamp: string } | undefined;
      const file = JOB_ID.test(job) && (await this.files.stat(`${job}/job.json`));
      if (!file) return;
      if (known?.stamp !== file.version) await this.#loadJob(job);
      const head = this.head(job);
      if (!head) return { problem: "This job has a mistake right now" };
      let row = this.q("SELECT body FROM tasks WHERE job = ? AND id = ?").get(job, id) as
        { body: string | null } | undefined;
      if (!row) {
        const filed = required(this.q("SELECT filed FROM jobs WHERE id = ?").get(job)).filed;
        if (!filed || !safePath(id)) return;
        let own: string | undefined;
        for (const dir of ["tasks", "items"]) if (await this.files.stat(`${job}/${dir}/${id}.json`)) own ??= dir;
        if (!own) return;
        this.q("INSERT INTO tasks(job, id, pos, file) VALUES(?, ?, 0, ?)").run(job, id, `${own}/${id}.json`);
        row = { body: null };
      }
      const now = await this.look(head, id, row.body),
        old = required(this.q("SELECT material, state, fresh FROM tasks WHERE job = ? AND id = ?").get(job, id));
      if (!old.fresh || old.material !== now.material || old.state !== now.state) {
        this.all(() => this.#keep(head, id, now));
        this.revision++;
      }
      return { head, now };
    });
  }

  head(id: string): Head | undefined {
    const row = this.q("SELECT head FROM jobs WHERE id = ?").get(id) as { head: string | null } | undefined;
    return row?.head ? (JSON.parse(row.head) as Head) : undefined;
  }
  jobs = (): Head[] =>
    (this.q("SELECT id FROM jobs WHERE head IS NOT NULL ORDER BY id").all() as { id: string }[]).flatMap(
      ({ id }) => this.head(id) ?? [],
    );
  /** What is wrong, by file. */
  problems(most = 20): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const p of this.q("SELECT file, text FROM problems").all() as { file: string; text: string }[])
      out.set(p.file, JSON.parse(p.text) as string[]);
    for (const [job, found] of this.#knots()) out.set(`${job}/job.json`, found);
    for (const j of this.q("SELECT id, filed FROM jobs WHERE head IS NOT NULL").all() as {
      id: string;
      filed: number;
    }[]) {
      const bad = this.q("SELECT id, file, problem FROM tasks WHERE job = ? AND problem IS NOT NULL LIMIT ?").all(
        j.id,
        most,
      ) as {
        id: string;
        file: string;
        problem: string;
      }[];
      if (!j.filed && bad.length)
        out.set(
          `${j.id}/job.json`,
          bad.map((b) => b.problem),
        );
      else for (const b of bad) out.set(`${j.id}/${b.file}`, [b.problem]);
      if (!this.q("SELECT 1 FROM tasks WHERE job = ? LIMIT 1").get(j.id))
        out.set(`${j.id}/job.json`, ['has no tasks. Add "tasks", or a folder "tasks" with a file for each']);
    }
    return out;
  }

  #knot = { listed: -1, found: new Map<string, string[]>() };
  /** Relations that are wrong, in jobs whose tasks have files of their own. Other jobs are checked as a whole. */
  #knots(): Map<string, string[]> {
    if (this.#knot.listed === this.#listed) return this.#knot.found;
    const found = new Map<string, string[]>();
    const jobs = this.q(
      `SELECT id FROM jobs j WHERE filed AND head IS NOT NULL
      AND EXISTS(SELECT 1 FROM relations r WHERE r.job = j.id)`,
    ).all() as { id: string }[];
    for (const { id } of jobs) {
      const all = new Map<string, Relation[]>();
      for (const { task, kind, other } of this.q("SELECT task, kind, other FROM relations WHERE job = ?").all(id) as {
        task: string;
        kind: Relation["kind"];
        other: string;
      }[]) {
        const mine = all.get(task);
        if (mine) mine.push({ kind, task: other });
        else all.set(task, [{ kind, task: other }]);
        if (!all.has(other) && this.q("SELECT 1 FROM tasks WHERE job = ? AND id = ?").get(id, other))
          all.set(other, []);
      }
      const wrong = relationMistakes([...all].map(([task, relations]) => ({ id: task, relations })));
      if (wrong.length) found.set(id, wrong);
    }
    this.#knot = { listed: this.#listed, found };
    return found;
  }

  #where(job: string, s: Scope): { from: string; values: Record<string, SQLInputValue>; order: string } {
    const values: Record<string, SQLInputValue> = { job };
    // The index named here holds everything a list is made of, so skipping a million rows does not read them.
    let from = "tasks i INDEXED BY task_order WHERE i.job = :job",
      order = "i.pos, i.id";
    if (s.audit) {
      from = "picks p CROSS JOIN tasks i ON i.job = p.job AND i.id = p.task WHERE p.job = :job AND p.audit = :audit";
      order = "p.n";
      values.audit = s.audit;
    }
    if (s.show === "disabled") {
      // From an index of its own, because there are usually few of them.
      if (!s.audit) from = "tasks i WHERE i.job = :job";
      from += " AND i.disabled IS NOT NULL";
    } else if (s.show === "enabled") from += " AND i.disabled IS NULL";
    else if (s.show === "changed") {
      const mine = "SELECT DISTINCT task FROM annotations WHERE job = :job AND annotator = :annotator";
      // From the annotations, because there are usually far fewer of them than tasks.
      if (s.audit) from += ` AND i.id IN (${mine})`;
      else from = `(${mine}) x CROSS JOIN tasks i ON i.job = :job AND i.id = x.task WHERE true`;
      // While a task is not here, nobody knows whether it has changed.
      from += ` AND i.disabled IS NULL AND i.material IS NOT NULL AND i.id NOT IN (${ANNOTATED})`;
      values.annotator = s.annotator;
    } else if (s.show && s.show !== "all") {
      from += ` AND i.id ${s.show === "open" ? "NOT " : ""}IN (${ANNOTATED})`;
      if (!s.audit || s.show === "open") from += " AND i.disabled IS NULL";
      values.annotator = s.annotator;
    }
    if (s.category !== undefined) {
      // "0" is the next character after "/", so this is every path below the category.
      from += " AND (i.category = :category OR (i.category > :category || '/' AND i.category < :category || '0'))";
      values.category = s.category;
    }
    return { from, values, order };
  }
  #counts = new Map<string, { revision: number; n: number }>();
  /** How many tasks a list has. */
  count(job: string, s: Omit<Scope, "search">): number {
    const key = json([job, s.audit, s.show, s.annotator, s.category]),
      known = this.#counts.get(key);
    if (known?.revision === this.revision) return known.n;
    const { from, values } = this.#where(job, s);
    let n: number;
    if (s.show === "open" && !s.audit)
      n = this.count(job, { ...s, show: "enabled" }) - this.count(job, { ...s, show: "annotated" });
    else if (s.show === "enabled")
      n = this.count(job, { ...s, show: "all" }) - this.count(job, { ...s, show: "disabled" });
    else if (s.show === "annotated" && !s.audit && s.category === undefined)
      // From the annotations, because there are usually far fewer of them than tasks.
      n = required(
        this.q(`SELECT count(*) n FROM (SELECT DISTINCT task FROM (${ANNOTATED} AND i.disabled IS NULL))`).get({
          job,
          annotator: s.annotator,
        }),
      ).n as number;
    else n = required(this.q(`SELECT count(*) n FROM ${from}`).get(values)).n as number;
    if (this.#counts.size > 200) this.#counts.clear();
    this.#counts.set(key, { revision: this.revision, n });
    return n;
  }
  /** One part of a list, and how long the whole list is. */
  async list(job: string, s: Scope, offset: number, limit: number): Promise<{ total: number; rows: TaskRow[] }> {
    const { from, values, order } = this.#where(job, s);
    let ids: string[], total: number;
    if (s.search) {
      const all = await this.#search(job, s);
      total = all.length;
      ids = all.slice(offset, offset + limit);
    } else {
      total = this.count(job, s);
      ids = (
        this.q(`SELECT i.id FROM ${from} ORDER BY ${order} LIMIT :limit OFFSET :offset`).all({
          ...values,
          limit,
          offset,
        }) as {
          id: string;
        }[]
      ).map((r) => r.id);
    }
    const row = this.q(`SELECT i.id, i.title, i.body, i.category, i.material, i.problem, i.disabled, i.state,
      EXISTS(SELECT 1 FROM annotations a WHERE a.job = i.job AND a.task = i.id AND a.annotator = ?1 AND ${COUNTS}) annotated,
      EXISTS(SELECT 1 FROM annotations a WHERE a.job = i.job AND a.task = i.id AND a.annotator = ?1) given
      FROM tasks i WHERE i.job = ?2 AND i.id = ?3`);
    return { total, rows: ids.flatMap((id) => (row.get(s.annotator, job, id) as TaskRow | undefined) ?? []) };
  }
  /** Goes up when a list may have other tasks or titles. */
  #listed = 0;
  #found: { key: string; at: string; ids: Promise<string[]> }[] = [];
  /** Finds tasks by their name and title. The last few results are kept, for the pages that follow. */
  #search(job: string, s: Scope): Promise<string[]> {
    const key = json([job, s]),
      at = `${this.#listed} ${s.show && s.show !== "all" ? this.revision : ""}`,
      known = this.#found.find((f) => f.key === key && f.at === at);
    if (known) return known.ids;
    const ids = this.#look(job, s);
    this.#found = [...this.#found.filter((f) => f.key !== key), { key, at, ids }].slice(-4);
    ids.catch(() => (this.#found = this.#found.filter((f) => f.ids !== ids)));
    return ids;
  }
  /** In parts, so other requests are answered in between. */
  async #look(job: string, s: Scope): Promise<string[]> {
    const { from, values, order } = this.#where(job, s),
      like = `%${required(s.search).replace(/[\\%_]/g, "\\$&")}%`,
      key = s.audit ? "p.n > :pos AND :id = :id" : "(i.pos, i.id) > (:pos, :id)",
      part = this.q(`SELECT ${s.audit ? "p.n" : "i.pos"} pos, i.id, i.id LIKE :like ESCAPE '\\' OR
        coalesce(i.title, '') LIKE :like ESCAPE '\\' hit
        FROM ${from} AND ${key} ORDER BY ${order} LIMIT 20000`),
      out: string[] = [];
    for (let last = { pos: -1, id: "" }; ;) {
      const rows = part.all({ ...values, like, ...last }) as { pos: number; id: string; hit: number }[];
      for (const r of rows) if (r.hit) out.push(r.id);
      if (rows.length < 20000) return out;
      last = { pos: required(rows.at(-1)).pos, id: required(rows.at(-1)).id };
      await pause();
    }
  }
  /** Where a task is in a list, and which come before and after it. */
  around(job: string, s: Scope, id: string): { at: number; before?: string; after?: string } | undefined {
    const plain = { ...s, show: "all" as const },
      { from, values } = this.#where(job, plain);
    const own = s.audit
      ? this.q("SELECT n a, '' b FROM picks WHERE job = ? AND audit = ? AND task = ?").get(job, s.audit, id)
      : this.q("SELECT pos a, id b FROM tasks WHERE job = ? AND id = ?").get(job, id);
    if (!own) return;
    const cols = s.audit ? "(p.n, '')" : "(i.pos, i.id)",
      sort = (d: string) => (s.audit ? `p.n ${d}` : `i.pos ${d}, i.id ${d}`),
      key = { ...values, a: required(own.a), b: required(own.b) };
    const one = (op: string, d: string) =>
      this.q(`SELECT i.id FROM ${from} AND ${cols} ${op} (:a, :b) ORDER BY ${sort(d)} LIMIT 1`).get(key)?.id as
        string | undefined;
    return {
      at: required(this.q(`SELECT count(*) n FROM ${from} AND ${cols} < (:a, :b)`).get(key)).n as number,
      before: one("<", "DESC"),
      after: one(">", "ASC"),
    };
  }
  /** The next tasks without an annotation, after this one and then from the start. */
  nextOpen(job: string, s: Scope, after: string | undefined, most: number): string[] {
    const { from, values, order } = this.#where(job, { ...s, show: "open" }),
      cols = s.audit ? "(p.n, '')" : "(i.pos, i.id)";
    const own =
      after === undefined
        ? undefined
        : s.audit
          ? this.q("SELECT n a, '' b FROM picks WHERE job = ? AND audit = ? AND task = ?").get(job, s.audit, after)
          : this.q("SELECT pos a, id b FROM tasks WHERE job = ? AND id = ?").get(job, after);
    const take = (extra: string, more: object, limit: number) =>
      (
        this.q(
          `SELECT i.id FROM ${from} AND i.problem IS NULL ${s.audit ? "" : `AND ${FREE}`} ${extra} ORDER BY ${order} LIMIT :limit`,
        ).all({
          ...values,
          ...more,
          limit,
        }) as { id: string }[]
      ).map((r) => r.id);
    if (!own) return take("", {}, most);
    const key = { a: required(own.a), b: required(own.b) },
      found = take(`AND ${cols} > (:a, :b)`, key, most);
    return found.length < most ? [...found, ...take(`AND ${cols} < (:a, :b)`, key, most - found.length)] : found;
  }
  /** How a task stands to others, from both sides. */
  relations(job: string, task: string, annotator: string) {
    return this.q(
      `SELECT x.kind, x.task, x.word "as", x.back, i.title,
        EXISTS(SELECT 1 FROM annotations a WHERE a.job = i.job AND a.task = i.id AND a.annotator = ?3 AND ${COUNTS}) annotated
      FROM (SELECT kind, other task, word, 0 back FROM relations WHERE job = ?1 AND task = ?2
        UNION ALL SELECT kind, task, word, 1 FROM relations WHERE job = ?1 AND other = ?2) x
      JOIN tasks i ON i.job = ?1 AND i.id = x.task ORDER BY x.back, x.kind, i.pos, i.id LIMIT 200`,
    ).all(job, task, annotator) as {
      kind: Relation["kind"];
      task: string;
      as?: string;
      title: string | null;
      back: number;
      annotated: number;
    }[];
  }
  /** Tasks that this annotator has to annotate before this one. Nothing waits for a disabled task, and a task that an audit picked waits for nothing. */
  waiting = (job: string, task: string, annotator: string): string[] =>
    (
      this.q(
        `SELECT r.other FROM relations r JOIN tasks i ON i.job = r.job AND i.id = r.other
        WHERE r.job = ?1 AND r.task = ?2 AND r.kind = 'after' AND i.disabled IS NULL
        AND NOT EXISTS (SELECT 1 FROM annotations a WHERE a.job = i.job AND a.task = i.id AND a.annotator = ?3 AND ${COUNTS})
        AND NOT EXISTS (SELECT 1 FROM picks p WHERE p.job = ?1 AND p.task = ?2)
        ORDER BY i.pos, i.id`,
      ).all(job, task, annotator) as { other: string }[]
    ).map((r) => r.other);
  /** The annotations that count: each annotator's latest for each task that is not disabled, in the order of the tasks. */
  *current(job: string, annotator?: string): Generator<Saved> {
    const rows = this.db.prepare(`SELECT a.task, a.annotator, a.body FROM annotations a
      JOIN tasks i ON i.job = a.job AND i.id = a.task
      WHERE a.job = ? AND (? IS NULL OR a.annotator = ?) AND i.disabled IS NULL AND ${COUNTS}
      ORDER BY i.pos, i.id, a.annotator, a.at DESC, a.save DESC`);
    let last = "";
    for (const r of rows.iterate(job, annotator ?? null, annotator ?? null)) {
      const key = json([r.task, r.annotator]);
      if (key !== last) yield JSON.parse(r.body as string);
      last = key;
    }
  }
  /** One person's annotations to one task for its present material, oldest first. */
  annotationsTo = (job: string, task: string, annotator: string, material: string): Saved[] =>
    (
      this.q(
        "SELECT body FROM annotations WHERE job = ? AND task = ? AND annotator = ? AND material = ? ORDER BY at, save",
      ).all(job, task, annotator, material) as { body: string }[]
    ).map((r) => JSON.parse(r.body) as Saved);
  /** All annotations to one task, for whatever it was at the time, newest first. */
  history = (job: string, task: string, annotator?: string): Saved[] =>
    (
      this.q(
        `SELECT body FROM annotations WHERE job = ?1 AND task = ?2 AND (?3 IS NULL OR annotator = ?3)
        ORDER BY at DESC, save DESC`,
      ).all(job, task, annotator ?? null) as { body: string }[]
    ).map((r) => JSON.parse(r.body) as Saved);
  /** What a person saw when they gave an annotation. Undefined for annotations from before version 0.3. */
  seen(job: string, material: string): Seen | undefined {
    const row = this.q("SELECT body FROM seen WHERE job = ? AND material = ?").get(job, material);
    return row && (JSON.parse(row.body as string) as Seen);
  }
}

export interface Read {
  task?: Task;
  material: string | null;
  /** The hashes of the task's media. */
  files: string[];
  problem: string | null;
  /** A file has other content than the task was made for. */
  stale?: boolean;
  state: State;
  /** What has to be downloaded before a person can see the task. */
  missing: { file: string; pointer?: Pointer }[];
}
/** The place of a task's category in the order of the work. Tasks without one come first. */
const ranks = (head: Head) => {
  const places = new Map(flat(head.categories).map((c, n) => [c.path, n + 1]));
  return (t: Task) => places.get(t.category ?? "") ?? 0;
};
/** A short text for a list. */
const titleOf = (i: Task) =>
  (i.title || i.text?.find((t) => t.marked)?.words || i.text?.[0]?.words || i.media?.[0]?.alt || i.note || "").slice(
    0,
    200,
  ) || null;
