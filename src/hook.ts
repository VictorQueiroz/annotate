import { required } from "./required.ts";
// Imports the sessions of Claude Code by themselves, for a project where somebody turned that on.
// Claude Code calls `annotate hook session` when a session ends. It gives a hook little time and a session can be large, so
// the import happens in a process of its own, which goes on when Claude Code is gone.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Imported } from "./api.ts";
import { put } from "./disk.ts";

export interface HookOptions {
  /** At most this many steps of each session, by chance. */
  limit: number;
  steps?: string;
  folder?: string;
  config?: string;
  /** The sessions may get into Git and into the remote. */
  share?: boolean;
}
export interface Took {
  at: string;
  job: string;
  session: string;
  /** What came of it, in words. */
  result: string;
  ok: boolean;
}
type Obj = Record<string, unknown>;
interface Command extends Obj {
  command?: string;
  args?: string[];
}
interface Group extends Obj {
  hooks?: Command[];
}
interface Settings extends Obj {
  hooks?: { SessionEnd?: Group[] } & Obj;
}

const EVENT = "SessionEnd";
const isOurs = (h: Command) => Array.isArray(h?.args) && h.args[1] === "hook" && h.args[2] === "session";
/** The settings that Claude Code keeps for one person in one project. */
const settingsOf = (project: string) => join(project, ".claude/settings.local.json");

async function read(file: string): Promise<Settings> {
  const text = await readFile(file, "utf8").catch((e) => {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return "";
  });
  if (!text.trim()) return {};
  let all: unknown;
  try {
    all = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not JSON, so it was left as it is`);
  }
  const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v),
    hooks = isObj(all) ? (all.hooks ?? {}) : undefined;
  if (!isObj(hooks) || !Array.isArray(hooks[EVENT] ?? []))
    throw new Error(`${file} has another form than expected, so it was left as it is`);
  return all as Settings;
}
/** Everything but our hook stays as it is. */
async function change(project: string, ours?: Command) {
  const link = settingsOf(project),
    file = existsSync(link) ? realpathSync(link) : link,
    all = await read(file),
    { [EVENT]: groups = [], ...others } = all.hooks ?? {},
    left = groups.flatMap((g) => {
      if (!g.hooks?.some(isOurs)) return [g];
      const hooks = g.hooks.filter((h) => !isOurs(h));
      return hooks.length ? [{ ...g, hooks }] : [];
    });
  if (ours) left.push({ hooks: [ours] });
  const { hooks: _, ...rest } = all,
    hooks = { ...others, ...(left.length && { [EVENT]: left }) },
    next = { ...rest, ...(Object.keys(hooks).length && { hooks }) },
    mode = await stat(file).then(
      (s) => s.mode & 0o777,
      () => undefined,
    );
  await put(file, `${JSON.stringify(next, null, 2)}\n`, mode);
}

/** The path to this Node that stays when Node is updated, if there is one. Homebrew's own path has the version in it. */
function node() {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const at = join(dir, process.platform === "win32" ? "node.exe" : "node");
    try {
      if (dir && realpathSync(at) === realpathSync(process.execPath)) return at;
    } catch {
      // Not here.
    }
  }
  return process.execPath;
}
const git = (project: string, ...args: string[]) => spawnSync("git", ["-C", project, ...args], { encoding: "utf8" });

function flags(o: HookOptions) {
  return [
    ...["--limit", String(o.limit)],
    ...(o.steps ? ["--steps", o.steps] : []),
    ...(o.folder ? ["--folder", o.folder] : []),
    ...(o.config ? ["--config", o.config] : []),
    ...(o.share ? ["--share"] : []),
  ];
}
/** `path` is the folder with the jobs. */
export async function turnOn(cli: string, project: string, job: string, path: string, o: HookOptions) {
  if (/[\\/]_npx[\\/]/.test(cli)) throw new Error("npx removes annotate again at some time. Install it first");
  const file = settingsOf(project);
  if (git(project, "ls-files", "--error-unmatch", file).status === 0)
    throw new Error(`${file} is in Git, so this would import the sessions of everybody. Take it out of Git first`);
  if (!o.share) {
    const ignore = join(path, job, ".gitignore");
    if (!existsSync(ignore)) await put(ignore, "# Sessions often hold passwords and private data.\n*\n");
  }
  await change(project, {
    type: "command",
    command: node(),
    args: [cli, "hook", "session", job, project, ...flags(o)],
    timeout: 10,
  });
  // Claude Code does this too for a file that it creates itself.
  if (git(project, "check-ignore", "-q", file).status === 1) {
    const exclude = git(project, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude").stdout.trim();
    if (exclude) {
      const now = await readFile(exclude, "utf8").catch(() => "");
      await put(exclude, `${now}${now && !now.endsWith("\n") ? "\n" : ""}**/.claude/settings.local.json\n`);
    }
  }
}
export async function turnOff(project: string): Promise<boolean> {
  if (!(await ours(project))) return false;
  await change(project);
  return true;
}
async function ours(project: string) {
  const all = await read(settingsOf(project));
  return (all.hooks?.[EVENT] ?? []).flatMap((g) => g.hooks ?? []).find(isOurs);
}

export interface HookStatus {
  on: boolean;
  job?: string;
  /** Where the sessions go, and which of their steps. */
  options?: string[];
  /** A program that the hook needs and that is gone. */
  gone?: string;
  /** The latest imports, the newest first. */
  latest: Took[];
}
export async function hookStatus(project: string, home: string): Promise<HookStatus> {
  const h = await ours(project),
    gone = h && [required(h.command), required(h.args)[0]].find((f) => !existsSync(f)),
    db = await log(home);
  const latest = db
    .prepare("SELECT at, job, session, result, ok FROM took WHERE project = ? ORDER BY rowid DESC LIMIT 5")
    .all(project)
    .map((r): Took => ({
      at: String(r.at),
      job: String(r.job),
      session: String(r.session),
      result: String(r.result),
      ok: !!r.ok,
    }));
  db.close();
  return {
    on: !!h,
    ...(h && { job: required(h.args)[3], options: required(h.args).slice(5) }),
    ...(gone && { gone }),
    latest,
  };
}
async function log(home: string) {
  await mkdir(home, { recursive: true });
  const db = new DatabaseSync(join(home, "hook.db"));
  db.exec(`PRAGMA busy_timeout = 3600000;
    CREATE TABLE IF NOT EXISTS took (at TEXT, project TEXT, job TEXT, session TEXT, result TEXT, ok INTEGER)`);
  return db;
}

/** What Claude Code calls. It must be done at once. */
export async function sessionEnded(cli: string, job: string, project: string, o: HookOptions) {
  let text = "";
  for await (const piece of process.stdin) text += piece;
  const { transcript_path: file } = JSON.parse(text) as { transcript_path?: unknown };
  if (typeof file !== "string" || !file) throw new Error("Claude Code named no file with the session");
  spawn(process.execPath, [cli, "hook", "take", job, project, file, ...flags(o)], {
    cwd: dirname(cli),
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  }).unref();
}
/** Imports one session, and notes what came of it. `why` says that it may not. */
export async function take(
  cli: string,
  job: string,
  project: string,
  file: string,
  home: string,
  o: HookOptions,
  why?: string,
) {
  // Claude Code may still be writing the last lines.
  for (let size = -1, tries = 0; tries < 30; tries++) {
    const now = await stat(file).then(
      (s) => s.size,
      () => 0,
    );
    if (now && now === size) break;
    size = now;
    await new Promise((done) => setTimeout(done, 1000));
  }
  const db = await log(home);
  // Two sessions can end together, and both would write the job. A process that dies lets go of this by itself.
  db.exec("BEGIN IMMEDIATE");
  let ok = false,
    result = why ?? "";
  if (!why) {
    const { limit, steps, folder, config } = o,
      done = spawnSync(
        process.execPath,
        [cli, "import", job, file, "--json", ...flags({ limit, steps, folder, config })],
        { cwd: project, encoding: "utf8", windowsHide: true },
      );
    ok = done.status === 0;
    if (ok) {
      const { tasks, steps: all } = JSON.parse(done.stdout) as Imported;
      result = `${tasks} of ${all} steps`;
    } else {
      const said = done.stderr?.trim().split("\n").at(-1) ?? "";
      try {
        result = (JSON.parse(said) as { error: string }).error;
      } catch {
        result = said || done.error?.message || "the import stopped";
      }
    }
  }
  const session = file.replace(/^.*[\\/]/, "").replace(/\.\w+$/, "");
  db.prepare("INSERT INTO took VALUES (?, ?, ?, ?, ?, ?)").run(
    new Date().toISOString(),
    project,
    job,
    session,
    result,
    +ok,
  );
  db.exec("COMMIT");
  db.close();
}
