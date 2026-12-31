#!/usr/bin/env node
import { required } from "./required.ts";
import { createHash } from "node:crypto";
import { createReadStream, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import type { Agreement, Report } from "./api.ts";
import { Backend } from "./backend.ts";
import type { Saved } from "./jobs.ts";
import { serve } from "./server.ts";
import { isElsewhere, openStorage } from "./storage.ts";
import { KINDS, type Kind, type TraceFile } from "./trace.ts";
import { JOB_ID } from "./validate.ts";

// Node 22 and 24 announce SQLite as experimental on every start, which would mix with the errors of a script.
process.removeAllListeners("warning");

const HELP = `annotate: ask a person questions about JSON files in a folder

  annotate blend <file>   prepare a trusted Blender scene for review
  annotate serve          open the page for the phone and keep it running
  annotate status         show how far each job is
  annotate tasks <job>    print the tasks with their categories and relations, as JSON
  annotate annotations <job>
                          print the annotations that count, as JSON
  annotate history <job> <task>
                          print every annotation to a task, with what it was given for and what changed since
  annotate wait <job>     return when every task of a job has an annotation, or is disabled
  annotate label <job>    let a model on this computer label every task
  annotate audit <job>    pick the tasks a person checks, to correct the model's labels
  annotate report <job>   show the corrected numbers, once the audit is annotated
  annotate import <job> <file or folder …>
                          make a task of every step in the traces of AI agents
  annotate hook on [job]  import every Claude Code session of this folder when it ends (default job: sessions)
  annotate hook off       stop that. What was imported stays
  annotate hook           show whether that is on, and the latest imports
  annotate agreement <job>
                          show how far the people who annotated a job agree
  annotate download <job> [task …]
                          get a task's files from the remote or Git LFS, or those of all tasks
  annotate check          look for mistakes in the job files
  annotate sync           bring the folder and the remote in step
  annotate guide          explain the job format, for people and agents
  annotate mcp            offer these commands as MCP tools over stdio, for the current folder

  --folder <address>    where the jobs are: a path (default: annotations), s3://…, drive://… or a module
  --remote <address>    s3://bucket/prefix, drive://folder-id, folder:path or a module
  --annotator <name>    who annotates (serve, default: a1), or whose annotations to use
  --config <file>       settings (default: annotate.json, if there is one)
  --env <file>          read credentials from a file
  --json                print JSON

  serve    --port <n> (default: 5180)  --title <text>  --host <name>  --local
  tasks    --category <path>  --open  only those without an annotation
  annotations  --all  also replaced and outdated annotations
  wait     --timeout <seconds>
  label    --model apple (default) | http://127.0.0.1:<port>  --name <model>  --limit <n>  --download
  audit    --budget <n> (default: 100)  --question <key>  --run <label run>
  import   --title <text>  --questions <file>  --steps reply,tool,message  --limit <n>  that many steps, by chance
  hook on  --limit <n> (default: 20)  steps of each session, by chance  --steps reply,tool,message
           --share  let the sessions get into Git and the remote
  report   --audit <id> (default: the latest)
  status, annotations  --sync  bring the folder in step first
  serve, sync  --on-demand  leave tasks in the remote until somebody opens them
  sync     --prefer local|remote  settle files that changed on both sides

Exit codes: 0 done, 1 failed or mistakes found, 2 wrong usage, 3 time is over, 4 sync conflicts`;

class Usage extends Error {}
const print = (v: unknown) => console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        folder: { type: "string" },
        remote: { type: "string" },
        annotator: { type: "string" },
        config: { type: "string" },
        env: { type: "string" },
        port: { type: "string" },
        title: { type: "string" },
        host: { type: "string" },
        prefer: { type: "string" },
        timeout: { type: "string" },
        local: { type: "boolean" },
        json: { type: "boolean" },
        all: { type: "boolean" },
        open: { type: "boolean" },
        category: { type: "string" },
        sync: { type: "boolean" },
        "on-demand": { type: "boolean" },
        model: { type: "string" },
        name: { type: "string" },
        limit: { type: "string" },
        download: { type: "boolean" },
        budget: { type: "string" },
        question: { type: "string" },
        run: { type: "string" },
        audit: { type: "string" },
        questions: { type: "string" },
        steps: { type: "string" },
        share: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (e) {
    throw new Usage((e as Error).message);
  }
}
const SETTINGS = [
  "folder",
  "remote",
  "annotator",
  "port",
  "title",
  "host",
  "on-demand",
  "lfs",
  "model",
  "name",
] as const;
type Settings = Partial<Record<(typeof SETTINGS)[number], string>>;
async function settings(file?: string, optional = !file): Promise<Settings> {
  const text = await readFile(file ?? "annotate.json", "utf8").catch((e) => {
    if (!optional || (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return "{}";
  });
  const found = JSON.parse(text) as Record<string, string>;
  for (const [key, value] of Object.entries(found)) {
    if (!SETTINGS.includes(key as "folder"))
      throw new Usage(`${file ?? "annotate.json"} has an unknown setting: ${key}`);
    found[key] = String(value);
  }
  return found;
}
const whole = (name: string, text: string) => {
  const n = number(name, text);
  if (!n || !Number.isInteger(n)) throw new Usage(`--${name} must be a whole number from 1`);
  return n;
};
const kinds = (text?: string) => {
  const steps = text?.split(",").map((s) => s.trim() as Kind),
    odd = steps?.find((s) => !KINDS.includes(s));
  if (odd !== undefined) throw new Usage(`--steps takes ${KINDS.join(", ")}, not "${odd}"`);
  return steps;
};
const number = (name: string, text: string) => {
  const n = Number(text);
  if (!text.trim() || !Number.isFinite(n) || n < 0) throw new Usage(`--${name} must be a number`);
  return n;
};

async function main(): Promise<number> {
  const { values: a, positionals } = parse(),
    [command, ...rest] = positionals;
  if (a.help || command === "help" || !command) {
    print(HELP);
    return a.help || command ? 0 : 2;
  }
  if (command === "blend") {
    if (rest.length !== 1) throw new Usage("blend needs a trusted .blend file");
    print(await (await import("./blend.ts")).preview(resolve(rest[0])));
    return 0;
  }
  if (command === "guide") {
    print(await readFile(new URL("../GUIDE.md", import.meta.url), "utf8"));
    return 0;
  }
  if (command === "mcp") {
    if (rest.length) throw new Usage("too many words");
    await (await import("./mcp.ts")).mcp();
    return -1;
  }
  if (command === "hook") return hook(rest, a);
  // `annotate mcp` holds this line open. When it is gone, also after a crash, nobody waits for this command any more.
  if (process.env.ANNOTATE_MCP) {
    process.stdin.resume().on("end", () => process.kill(process.pid, "SIGINT"));
    (process.stdin as import("node:net").Socket).unref();
  }
  const takesJob = [
    "annotations",
    "answers",
    "tasks",
    "wait",
    "label",
    "audit",
    "report",
    "download",
    "history",
    "import",
    "agreement",
  ].includes(command);
  if (!takesJob && !["serve", "status", "check", "sync"].includes(command))
    throw new Usage(`unknown command: ${command}`);
  if (command === "history" && rest.length !== 2) throw new Usage("history needs a job and a task");
  if (command === "import" && rest.length < 2) throw new Usage("import needs a job, and the files with the traces");
  if (["download", "history", "import"].includes(command) ? !rest.length : rest.length !== (takesJob ? 1 : 0))
    throw new Usage(takesJob ? `${command} needs one job` : `too many words`);
  if (a.prefer && a.prefer !== "local" && a.prefer !== "remote") throw new Usage("--prefer must be local or remote");
  if (a.env) loadEnvFile(a.env);

  const { "on-demand": onDemand, ...given } = a,
    s: Settings = { ...(await settings(a.config)), ...given },
    home = process.env.ANNOTATE_HOME ?? join(homedir(), ".config/annotate"),
    place = (s.folder ?? "annotations").replace(/^folder:/, ""),
    // Jobs that live elsewhere are worked on in a copy, which gets each task when somebody opens it.
    elsewhere = isElsewhere(place),
    path = elsewhere
      ? join(home, "copies", createHash("sha256").update(place).digest("hex").slice(0, 16))
      : resolve(place),
    address = elsewhere ? place : s.remote,
    later = onDemand ?? (s["on-demand"] ? s["on-demand"] === "true" : elsewhere),
    job = rest[0];
  const say = (text: string) => console.error(text);
  const uses = ["serve", "wait", "sync", "download"].includes(command) || a.sync || a.download || elsewhere;
  if (elsewhere && s.remote) throw new Usage("the folder is elsewhere already, so there can be no remote");
  if (!address && (a.sync || command === "sync"))
    throw new Usage("there is no remote. Set --remote, or remote in annotate.json");
  if (command === "serve" || command === "sync" || command === "import" || elsewhere)
    await mkdir(path, { recursive: true });
  const backend = await Backend.open({
    folder: path,
    home,
    annotator: s.annotator,
    title: s.title,
    remote: address && uses ? await openStorage(address) : undefined,
    address,
    later,
    lfs: s.lfs,
    log: say,
  });
  let told = "";
  const sync = async () => {
    const done = await backend.sync(a.prefer as "local" | undefined),
      conflicts = done.conflicts.join(", ");
    if (conflicts && conflicts !== told)
      say(`changed here and in the remote: ${conflicts}. Settle it with: annotate sync --prefer local|remote`);
    told = conflicts;
    return done;
  };

  if (command === "sync") {
    const done = await sync();
    print(a.json ? done : `${done.pulled.length} pulled, ${done.pushed.length} pushed`);
    return done.conflicts.length ? 4 : 0;
  }
  if (command === "serve") {
    const port = number("port", s.port ?? "5180");
    if (!Number.isInteger(port) || port > 65535) throw new Usage("--port must be from 0 to 65535");
    const made = await serve(backend, { home, port, host: s.host, local: a.local, log: say });
    if (a.json) console.log(JSON.stringify({ ...made, folder: path }));
    else {
      print(`${made.jobs} jobs in ${elsewhere ? place : path}. Open this private link on the phone:\n${made.url}`);
      if (process.stdout.isTTY && !a.local)
        (await import("qrcode-terminal")).default.generate(made.url, { small: true });
    }
    // The app closes this line when it quits, also when it crashes.
    if (process.env.ANNOTATE_APP) process.stdin.resume().on("end", () => process.exit());
    return -1;
  }

  if (a.sync || (elsewhere && command !== "wait")) await sync();
  const { store } = backend;
  const load = () =>
    backend.refresh().catch((e) => {
      throw (e as NodeJS.ErrnoException).code === "ENOENT" ? new Error(`there is no folder ${path}`) : e;
    });
  const progress = (id: string) => {
    const by: Record<string, number> = {},
      annotated = new Set<string>();
    for (const x of store.current(id, a.annotator)) {
      by[x.annotator] = (by[x.annotator] ?? 0) + 1;
      annotated.add(x.task);
    }
    const open: string[] = [];
    for (const { id: task } of store
      .q("SELECT id FROM tasks WHERE job = ? AND disabled IS NULL ORDER BY pos, id")
      .all(id) as {
      id: string;
    }[])
      if (!annotated.has(task)) open.push(task);
    return {
      id,
      title: required(store.head(id)).title,
      tasks: open.length + annotated.size,
      disabled: store.count(id, { annotator: backend.annotator, show: "disabled" }),
      done: !open.length,
      open,
      annotators: by,
    };
  };

  if (command === "wait") {
    const until = a.timeout ? Date.now() + number("timeout", a.timeout) * 1000 : Infinity;
    for (let synced = 0; ;) {
      if (backend.syncs && Date.now() - synced >= 30_000) {
        await sync().catch((e: Error) => say(`not synced, will try again: ${e.message}`));
        synced = Date.now();
      }
      await load();
      const there = !!store.head(job);
      if (!there && !backend.syncs) throw missingJob(job);
      const now = there && progress(job);
      if (now && !now.done) {
        // Nobody can annotate these, so waiting for them would never end.
        const bad = store
          .q("SELECT id, problem FROM tasks WHERE job = ? AND problem IS NOT NULL AND disabled IS NULL")
          .all(job) as {
          id: string;
          problem: string;
        }[];
        const blocked = new Set(bad.map((b) => b.id));
        if (now.open.every((id) => blocked.has(id)))
          throw new Error(`the open tasks cannot be annotated: ${bad.map((b) => b.problem).join("; ")}`);
      }
      if ((now && now.done) || Date.now() >= until) {
        const left = now ? `${now.tasks - now.open.length} of ${now.tasks} annotated` : "the job is not there yet";
        print(a.json ? now || { id: job, done: false } : left);
        return now && now.done ? 0 : 3;
      }
      await pause(Math.min(2000, Math.max(until - Date.now(), 0)));
    }
  }
  function missingJob(id: string) {
    const why = store.problems().get(`${id}/job.json`);
    return new Error(why ? `${id} has mistakes: ${why.join("; ")}` : `there is no job ${id} in ${path}`);
  }

  await load();
  if (command === "check") {
    const problems = store.problems(1000),
      wrong = new Set([...problems.keys()].map((f) => f.split("/")[0])),
      jobs = store
        .jobs()
        .map((j) => j.id)
        .filter((id) => !wrong.has(id));
    if (a.json) print({ jobs, problems: Object.fromEntries(problems) });
    else {
      for (const [file, all] of problems) for (const p of all) print(`${file}: ${p}`);
      print(`${jobs.length} jobs are fine, ${problems.size} files have mistakes`);
    }
    return problems.size ? 1 : 0;
  }
  if (command === "status") {
    const problems = store.problems(),
      jobs = store.jobs().map((j) => progress(j.id));
    if (a.json) print({ folder: path, jobs, problems: Object.fromEntries(problems) });
    else {
      for (const j of jobs) {
        const off = j.disabled ? `, ${j.disabled} disabled` : "";
        print(`${j.done ? "done" : "open"}  ${j.id}  ${j.tasks - j.open.length} of ${j.tasks}${off}`);
      }
      for (const file of problems.keys()) print(`mistakes  ${file}`);
      if (!jobs.length && !problems.size) print(`no jobs in ${path}`);
    }
    return 0;
  }
  if (command === "import") {
    const steps = kinds(a.steps),
      limit = a.limit === undefined ? undefined : whole("limit", a.limit);
    const done = await backend.import(job, await traceFiles(rest.slice(1)), {
      title: a.title,
      questions: a.questions && JSON.parse(await readFile(a.questions, "utf8")),
      steps,
      limit,
    });
    for (const name of done.unknown) say(`left out, because it is no trace: ${name}`);
    if (a.json) print(done);
    else {
      print(`${done.tasks} of ${done.steps} steps from ${done.runs} runs are tasks of ${job} now`);
      if (done.passed) print(`${done.passed} spans hold neither a model's words nor a tool, so they are no steps`);
      print("Traces often hold passwords and private data. Look at them before you share or sync the folder.");
    }
    return 0;
  }
  if (!store.head(job)) throw missingJob(job);

  if (command === "agreement") {
    const r = backend.agreement(job);
    print(a.json ? r : compared(r));
    return r.pairs.length ? 0 : 3;
  }
  if (command === "tasks") {
    const out: object[] = [],
      scope = { category: a.category, show: a.open ? ("open" as const) : ("all" as const) };
    for (let from = 0; ; from += 500) {
      const { rows } = await backend.page(job, scope, from, 500);
      for (const { id, title, category, state, problem, disabled, annotated } of rows) {
        const relations = store
          .q("SELECT kind, other task, word FROM relations WHERE job = ? AND task = ? ORDER BY kind, other")
          .all(job, id)
          .map(({ kind, task, word }) => ({ kind, task, ...(word !== null && { as: word }) }));
        const waiting = store.waiting(job, id, backend.annotator);
        out.push({ id, title, category, relations, annotated, waiting, disabled, state, problem });
      }
      if (rows.length < 500) break;
    }
    print(out);
    return 0;
  }
  if (command === "history") {
    print(await backend.history(job, rest[1], a.annotator));
    return 0;
  }
  if (command === "download") {
    if (backend.syncs && later && !elsewhere) await sync();
    await load();
    let files = 0;
    const named = rest.slice(1);
    for (const id of named)
      if (!store.q("SELECT 1 FROM tasks WHERE job = ? AND id = ?").get(job, id))
        throw new Error(`there is no task ${id}`);
    if (named.length) files = await backend.download(job, named);
    else
      for (let after = ""; ;) {
        const rows = store
          .q("SELECT id FROM tasks WHERE job = ? AND state <> 'here' AND id > ? ORDER BY id LIMIT 200")
          .all(job, after) as { id: string }[];
        if (!rows.length) break;
        after = required(rows.at(-1)).id;
        files += await backend.download(
          job,
          rows.map((r) => r.id),
        );
      }
    print(a.json ? { files } : `${files} files downloaded`);
    return 0;
  }
  if (command === "label") {
    const limit = a.limit ? number("limit", a.limit) : undefined,
      stop = () => backend.stopLabelling();
    process.once("SIGINT", stop);
    let shown = 0;
    backend.listen((e) => {
      if (e.type !== "labelling" || a.json || Date.now() - shown < 2000) return;
      shown = Date.now();
      say(`${e.labelling.done} of ${e.labelling.total}`);
    });
    const done = await backend.label(job, { model: s.model, name: s.name, limit, download: a.download });
    if (a.json) print(done);
    else {
      print(`${done.done} labelled by ${done.model}, ${done.unable} of them it could not label`);
      print(`These labels hold mistakes nobody has seen. Measure them with: annotate audit ${job}`);
    }
    return 0;
  }
  if (command === "audit") {
    const budget = a.budget === undefined ? undefined : number("budget", a.budget),
      { id, tasks, picks, question, model } = await backend.audit(job, { budget, question: a.question, run: a.run });
    if (a.json) print({ id, job, question, model, tasks, picked: picks.length });
    else {
      print(`Audit ${id}: ${picks.length} of ${tasks} tasks picked. They are waiting on the page and in the app.`);
      print(`When all are annotated: annotate report ${job}`);
      if (picks.length < 50 && picks.length < tasks) print("With fewer than 50 checks, expect wide margins.");
    }
    return 0;
  }
  if (command === "report") {
    const r = backend.report(job, a.audit, s.annotator);
    print(a.json ? r : written(r));
    return r.complete ? 0 : 3;
  }

  // Scripts from before version 0.3 call this "answers", and look for "item".
  const inOldWords = (x: Saved) => {
    if (command !== "answers") return x;
    const { task, ...rest } = x;
    return { ...rest, item: task };
  };
  const counts = [...store.current(job, a.annotator)];
  if (!a.all) return (print(counts.map(inOldWords)), 0);
  const saves = new Set(counts.map((x) => x.save));
  const all = store
    .q(
      `SELECT a.body FROM annotations a LEFT JOIN tasks i ON i.job = a.job AND i.id = a.task
      WHERE a.job = ?1 AND (?2 IS NULL OR a.annotator = ?2) ORDER BY i.id IS NULL, i.pos, i.id, a.at`,
    )
    .all(job, a.annotator ?? null) as { body: string }[];
  print(all.map(({ body }) => JSON.parse(body) as Saved).map((x) => ({ ...inOldWords(x), counts: saves.has(x.save) })));
  return 0;
}
async function hook([what = "status", ...rest]: string[], a: ReturnType<typeof parse>["values"]): Promise<number> {
  const { hookStatus, sessionEnded, take, turnOff, turnOn } = await import("./hook.ts"),
    cli = realpathSync(process.argv[1]),
    home = process.env.ANNOTATE_HOME ?? join(homedir(), ".config/annotate"),
    // Only these two are called with a project. Whoever types a command is in it.
    called = what === "session" || what === "take",
    project = called ? rest[1] : process.cwd(),
    most = { on: 1, off: 0, status: 0, session: 2, take: 3 }[what];
  if (most === undefined) throw new Usage(`hook takes on or off, not "${what}"`);
  if (rest.length > most || (called && rest.length < most)) throw new Usage("too many or too few words");
  const job = rest[0] ?? "sessions",
    steps = kinds(a.steps)?.join(","),
    limit = a.limit === undefined ? 20 : whole("limit", a.limit),
    from = (path?: string) => path && (isElsewhere(path) ? path : resolve(project, path.replace(/^folder:/, ""))),
    o = { limit, steps, folder: from(a.folder), config: a.config && resolve(project, a.config), share: a.share };
  if (what === "session") return (await sessionEnded(cli, job, project, o), 0);
  if (what === "status") {
    const s = await hookStatus(project, home);
    if (a.json) return (print(s), 0);
    print(
      s.on
        ? `on   sessions started in ${project} go to ${s.job}  (${required(s.options).join(" ")})`
        : `off  annotate hook on imports every Claude Code session started in ${project}`,
    );
    if (s.gone) print(`${s.gone} is gone, so nothing is imported. Run annotate hook on again`);
    for (const t of s.latest) print(`${t.ok ? "done  " : "failed"}  ${t.at}  ${t.session}  ${t.result}`);
    return 0;
  }
  if (what === "off") {
    const was = await turnOff(project);
    print(a.json ? { on: false } : was ? "Sessions are no longer imported. What was imported stays" : "It was off");
    return 0;
  }
  // Settings can change after somebody turned this on, so it is looked at again before each import.
  const s = await settings(o.config ?? join(project, "annotate.json"), !o.config),
    place = o.folder ?? required(from(s.folder ?? "annotations")),
    leaves = isElsewhere(place) || !!(a.remote ?? s.remote),
    why =
      leaves && !a.share
        ? "the jobs are in a remote, where the sessions would go too, with any passwords in them. If that is fine: annotate hook on --share"
        : undefined;
  if (what === "take") return (await take(cli, job, project, rest[2], home, o, why), 0);
  if (why) throw new Error(why);
  if (!JOB_ID.test(job)) throw new Usage("a job's name has only small letters, digits and dashes");
  await turnOn(cli, project, job, place, o);
  if (a.json) print(await hookStatus(project, home));
  else {
    print(
      `Every Claude Code session started in ${project} is imported into ${job} when it ends, up to ${limit} steps each.`,
    );
    print(
      a.share
        ? "Sessions often hold passwords and private data, and may now get into Git and the remote."
        : "They stay on this computer, and Git ignores them. Sessions often hold passwords and private data.",
    );
    print("To stop: annotate hook off");
  }
  return 0;
}
/** All files that could be traces. A folder is read with everything in it. */
async function traceFiles(paths: string[]): Promise<TraceFile[]> {
  const out: string[] = [];
  for (const path of paths) {
    if (!(await stat(path)).isDirectory()) out.push(path);
    else
      for (const f of await readdir(path, { recursive: true, withFileTypes: true }))
        if (f.isFile() && /\.jsonl?$/i.test(f.name)) out.push(join(f.parentPath, f.name));
  }
  if (!out.length) throw new Error("there are no .json or .jsonl files");
  return [...new Set(out)].sort().map((name) => ({
    name,
    text: () => createInterface({ input: createReadStream(name, "utf8"), crlfDelay: Infinity }),
  }));
}
const percent = (v: number) => `${(100 * v).toFixed(1)}%`;
/** The agreement as text. */
function compared(r: Agreement): string {
  const people = Object.entries(r.annotators);
  if (!r.pairs.length)
    return people.length < 2
      ? `Only ${people[0]?.[0] ?? "nobody"} has annotated ${r.job}. A second person needs annotate serve --annotator <name>.`
      : "No task was annotated by two people.";
  const lines: string[] = [];
  for (const p of r.pairs) {
    lines.push(`${p.a} and ${p.b}: ${p.tasks} tasks annotated by both`);
    for (const q of p.on) {
      const k = q.kappa,
        n = (v: number) => v.toFixed(2);
      lines.push(
        `  ${q.ask}${q.option === undefined ? "" : `  [${q.option}]`}`,
        `    the same on ${q.same} of ${q.tasks}, ${percent(q.share.share)} (${percent(q.share.low)} to ${percent(q.share.high)})`,
        k
          ? `    κ ${n(k.share)} (${n(k.low)} to ${n(k.high)})`
          : "    no κ, because both gave the same answer to every task",
        ...q.different.slice(0, 10).map((d) => `    ${d.task}  ${p.a}: ${d.a}, ${p.b}: ${d.b}`),
      );
      if (q.different.length > 10) lines.push(`    and ${q.different.length - 10} more, with --json`);
    }
    lines.push("");
  }
  lines.push("κ is the agreement beyond chance: 0 is what guessing gives, 1 is always the same. The margins are 95%.");
  if (r.left.length) lines.push(`Not compared, because they have no options: ${r.left.join(", ")}`);
  return lines.join("\n");
}
/** The report as text. */
function written(r: Report): string {
  if (r.changed) return `${r.changed} picked tasks have changed since. Make a new audit: annotate audit ${r.job}`;
  if (r.disabled)
    return `${r.disabled} picked tasks were disabled before anybody annotated them. Enable them, or make a new audit: annotate audit ${r.job}`;
  if (!r.complete)
    return `${r.annotated} of ${r.picked} annotated by ${r.annotator}. The numbers come when all are, because stopping early would make the margins wrong.`;
  const p = percent,
    wide = Math.max(8, ...r.values.map((v) => v.label.length));
  return [
    `${r.ask}  (${r.tasks} tasks, ${r.picked} checked by ${r.annotator})`,
    "",
    `${"".padEnd(wide)}  ${"model".padStart(7)}  ${"corrected".padStart(9)}  95% margin`,
    ...r.values.map(
      (v) =>
        `${v.label.padEnd(wide)}  ${p(v.model).padStart(7)}  ${p(v.estimate.share).padStart(9)}  ${p(v.estimate.low)} to ${p(v.estimate.high)}`,
    ),
    "",
    `${r.model} agrees with ${r.annotator} on ${p(required(r.agreement).share)} of the tasks (${p(required(r.agreement).low)} to ${p(required(r.agreement).high)}).`,
    ...r.mistakes.slice(0, 10).map((m) => `  ${m.count} × model: ${m.model ?? "no label"}, person: ${m.person}`),
    "",
    "The corrected numbers follow this person's judgment, not the truth itself.",
  ].join("\n");
}

const json = process.argv.includes("--json");
main().then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (e: Error) => {
    const text = e.message;
    console.error(json ? JSON.stringify({ error: text }) : `annotate: ${text}`);
    if (e instanceof Usage && !json) console.error("Run annotate --help for the commands.");
    process.exit(e instanceof Usage ? 2 : 1);
  },
);
