import { required } from "./required.ts";
// The command line as four MCP tools. Every call starts `annotate` itself, so an agent gets exactly what a person gets
// in a terminal, and nothing is implemented twice.
import { type ChildProcess, spawn } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";

const CLI = join(import.meta.dirname, "cli.js");
/** The most characters in one result. Clients cut longer ones, and then nobody knows what is missing. */
const ROOM = 40_000;

const INSTRUCTIONS = `annotate asks a person for their judgment on this project's material (texts, images, video, recordings).
Use it when the answer has to come from a person. Steps:
1. read what=guide, once, for the job format. 2. Write annotations/<job>/job.json with your own file tools.
3. read what=check, and fix every mistake. 4. page action=start, and give the person the link it returns.
5. wait, again and again until done is true. 6. read what=annotations.
Never write, change or guess an annotation: its file says that a person gave it. If a person has not answered, say so.
Labels made by a model are not a person's answers. Give shares from them only as "read what=report" corrects them.`;

/** The folder that the agent works in. Claude Code names it, other clients start the server in it. */
const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
async function place(project = ".", from = root): Promise<string> {
  const base = await realpath(root),
    found = await realpath(resolve(from, project)).catch(() => {
      throw new Error(`there is no ${project} in ${from}`);
    }),
    path = relative(base, found);
  if (path === ".." || path.startsWith("../") || isAbsolute(path)) throw new Error(`${project} is outside of ${base}`);
  return found;
}

type Options = Record<string, string | number | boolean | undefined>;
/** Everything the agent wrote stands behind "=" or "--", so none of it can turn into another option. */
const line = (command: string, words: string[], options: Options) => [
  CLI,
  command,
  "--json",
  ...Object.entries(options).flatMap(([k, v]) =>
    v === undefined || v === false ? [] : [v === true ? `--${k}` : `--${k}=${v}`],
  ),
  "--",
  ...words,
];
const start = (cwd: string, args: string[]) =>
  spawn(process.execPath, args, { cwd, env: { ...process.env, ANNOTATE_MCP: "1" }, stdio: "pipe" });
const reason = (stderr: string) => {
  const last = stderr.trim().split("\n").at(-1) ?? "";
  try {
    return String((JSON.parse(last) as { error: string }).error);
  } catch {
    return stderr.trim() || "annotate stopped without a reason";
  }
};

/** Runs a command to its end. Exit codes that come with a result, such as "mistakes found", are no errors. */
function run(cwd: string, signal: AbortSignal, command: string, words: string[], options: Options): Promise<unknown> {
  return new Promise((done, fail) => {
    const child = start(cwd, line(command, words, options)),
      out: Buffer[] = [],
      err: Buffer[] = [],
      // SIGINT, so that `label` saves what it has.
      stop = () => child.kill("SIGINT");
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    child.on("error", fail);
    child.on("close", () => {
      signal.removeEventListener("abort", stop);
      const text = Buffer.concat(out).toString();
      if (!text.trim()) return fail(new Error(reason(Buffer.concat(err).toString())));
      try {
        done(JSON.parse(text));
      } catch {
        fail(new Error(`annotate ${command} printed something that is not JSON`));
      }
    });
  });
}

/** As many rows as fit, and where the next ones start. */
function part(all: unknown[], from: number, limit: number) {
  const rows: unknown[] = [];
  let size = 0;
  for (const row of all.slice(from, from + limit)) {
    size += JSON.stringify(row).length;
    // One row always goes out, or a reader would never get past it.
    if (rows.length && size > ROOM) break;
    rows.push(row);
  }
  const next = from + rows.length;
  return { total: all.length, from, ...(next < all.length && { next }), rows };
}
/** A job lists its open tasks, which can be a million. */
const brief = (job: unknown) => {
  const { open, ...rest } = job as { open?: string[] };
  return open ? { ...rest, open: open.length, firstOpen: open.slice(0, 20) } : rest;
};

const text = (v: unknown) => ({
  content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v) }],
});
const tell = (work: Promise<unknown>) =>
  work.then(text, (e: Error) => ({ ...text(`annotate: ${e.message}`), isError: true }));

const job = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "small letters, digits and dashes"),
  where = {
    project: z.string().optional().describe("A folder inside the current one, if the jobs are not in the current one"),
    env: z.string().optional().describe("A file with the credentials of the remote, from the project folder"),
  };

/** Pages that are open, by folder. They end with this server. */
const pages = new Map<string, { child: ChildProcess; made: Promise<object> }>();
function open(cwd: string, options: Options): Promise<object> {
  const known = pages.get(cwd);
  if (known) return known.made;
  const child = start(cwd, line("serve", [], options)),
    made = new Promise<object>((done, fail) => {
      let err = "";
      child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
      createInterface(child.stdout).once("line", (l) => done(JSON.parse(l) as object));
      child.on("error", fail);
      child.on("close", () => {
        if (pages.get(cwd)?.child === child) pages.delete(cwd);
        fail(new Error(reason(err)));
      });
    });
  pages.set(cwd, { child, made });
  return made;
}

function server(version: string) {
  const s = new McpServer({ name: "annotate", version }, { instructions: INSTRUCTIONS });
  s.registerTool(
    "read",
    {
      title: "Read jobs and annotations",
      description:
        "Read annotate's jobs in the current folder. Changes nothing. `what` is one of: guide (the job format, read it before writing a job), check (mistakes in the job files), status (progress of every job), tasks, annotations (what people said, only what counts), history (of one task), report (corrected numbers of the latest audit), agreement (how far the people who annotated a job agree, with κ). All but guide, check and status need `job`. Lists come in parts: call again with from = next.",
      inputSchema: z.object({
        what: z.enum(["guide", "check", "status", "tasks", "annotations", "history", "report", "agreement"]),
        job: job.optional(),
        task: z.string().optional().describe("history: the task's id"),
        category: z.string().optional().describe("tasks: only this category"),
        open: z.boolean().optional().describe("tasks: only those without an annotation"),
        all: z.boolean().optional().describe("annotations: also replaced and outdated ones"),
        annotator: z.string().optional().describe("Only what this person said"),
        from: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(500).default(50),
        ...where,
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (a, ctx) =>
      tell(
        (async () => {
          if (a.what === "guide") return readFile(new URL("../GUIDE.md", import.meta.url), "utf8");
          const alone = a.what === "check" || a.what === "status",
            cwd = await place(a.project);
          if (!alone && !a.job) throw new Error(`${a.what} needs a job`);
          if (a.what === "history" && !a.task) throw new Error("history needs a task");
          const words = alone ? [] : a.what === "history" ? [required(a.job), required(a.task)] : [required(a.job)],
            found = await run(cwd, ctx.mcpReq.signal, a.what, words, {
              env: a.env,
              annotator: a.annotator,
              ...(a.what === "tasks" && { category: a.category, open: a.open }),
              ...(a.what === "annotations" && { all: a.all }),
            });
          if (Array.isArray(found)) return part(found, a.from, a.limit);
          if (a.what !== "status") return found;
          const { jobs, ...rest } = found as { jobs: unknown[] };
          return { ...rest, ...part(jobs.map(brief), a.from, a.limit) };
        })(),
      ),
  );
  s.registerTool(
    "wait",
    {
      title: "Wait for a person",
      description:
        "Wait until a person has annotated every task of a job. Returns done: false when the time is over, which is normal: people take minutes or days. Call it again, or tell the user and end your turn.",
      inputSchema: z.object({
        job,
        seconds: z.number().int().min(0).max(600).default(50).describe("Some clients give up after 60"),
        ...where,
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (a, ctx) =>
      tell(
        (async () =>
          brief(
            await run(await place(a.project), ctx.mcpReq.signal, "wait", [a.job], { timeout: a.seconds, env: a.env }),
          ))(),
      ),
  );
  s.registerTool(
    "page",
    {
      title: "Open the page for the person",
      description:
        "Start or stop the page where the person annotates, on their phone in the same network or on this computer. Returns a private link: give it to the user and to nobody else. The page ends with this session. For one that stays, the user runs `annotate serve` in a terminal.",
      inputSchema: z.object({
        action: z.enum(["start", "stop"]),
        port: z.number().int().min(0).max(65535).optional().describe("Another one, if 5180 is in use"),
        local: z.boolean().optional().describe("Only for this computer, not for the network"),
        ...where,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (a) =>
      tell(
        (async () => {
          const cwd = await place(a.project);
          if (a.action === "start") return open(cwd, { port: a.port, local: a.local, env: a.env });
          const known = pages.get(cwd);
          if (!known) return "No page was open from here.";
          await new Promise((done) => known.child.once("close", done).kill());
          return "The page is closed.";
        })(),
      ),
  );
  s.registerTool(
    "run",
    {
      title: "Import, label, audit, download or sync",
      description:
        "Change a job's files. action is one of: import (make a task of every step in traces of AI agents, from `files`: OpenTelemetry, LangSmith, Langfuse, chat messages, Who&When, Claude Code or Codex), label (a model on this computer labels the tasks. If it is stopped, the same call goes on where it was), audit (pick the tasks a person checks, to correct the model's labels), download (get files from the remote or Git LFS), sync (bring the folder and its remote in step, in both directions: ask the user first). All but sync need `job`.",
      inputSchema: z.object({
        action: z.enum(["import", "label", "audit", "download", "sync"]),
        job: job.optional(),
        tasks: z.array(z.string()).max(1000).optional().describe("download: only these"),
        files: z.array(z.string()).max(1000).optional().describe("import: files or folders inside the project"),
        title: z.string().optional().describe("import: the title of a new job"),
        questions: z
          .string()
          .optional()
          .describe("import: a JSON file with the list of questions for a new job. Without it, was the step right?"),
        limit: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("label: at most this many tasks. import: this many steps, by chance"),
        budget: z.number().int().min(1).optional().describe("audit: how many tasks the person checks (100)"),
        question: z.string().optional().describe("audit: the key of the question"),
        prefer: z
          .enum(["local", "remote"])
          .optional()
          .describe("sync: which side wins where both changed. It overwrites the other, so only if the user said so"),
        ...where,
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    (a, ctx) =>
      tell(
        (async () => {
          if (a.action !== "sync" && !a.job) throw new Error(`${a.action} needs a job`);
          if (a.action === "import" && !a.files?.length) throw new Error("import needs files");
          const cwd = await place(a.project),
            traces = a.action === "import" ? await Promise.all(required(a.files).map((f) => place(f, cwd))) : [],
            words =
              a.action === "sync" ? [] : [required(a.job), ...((a.action === "download" && a.tasks) || []), ...traces];
          return run(cwd, ctx.mcpReq.signal, a.action, words, {
            env: a.env,
            ...(a.action === "label" && { limit: a.limit }),
            ...(a.action === "import" && {
              limit: a.limit,
              title: a.title,
              questions: a.questions && (await place(a.questions, cwd)),
            }),
            ...(a.action === "audit" && { budget: a.budget, question: a.question }),
            ...(a.action === "sync" && { prefer: a.prefer }),
          });
        })(),
      ),
  );
  return s;
}

export async function mcp() {
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  serveStdio(() => server(version), { onerror: (e) => console.error(e.message) });
}
