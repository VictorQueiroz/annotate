import { required } from "../src/required.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { suite } from "./suite.ts";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Backend } from "../src/backend.ts";

const top = mkdtempSync(join(tmpdir(), "annotate-mcp-")),
  cwd = join(top, "project"),
  cli = join(import.meta.dirname, "../dist/cli.js"),
  env = { PATH: required(process.env.PATH), ANNOTATE_HOME: join(top, "home"), CLAUDE_PROJECT_DIR: cwd };
mkdirSync(join(cwd, "annotations"), { recursive: true });
cpSync(join(import.meta.dirname, "../fixture/demo"), join(cwd, "annotations/demo"), { recursive: true });
const client = new Client({ name: "test", version: "1.0.0" });
// It starts elsewhere, because only the variable names the project then.
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [cli, "mcp"], cwd: top, env, stderr: "inherit" }),
);
const { test, finish } = suite();
after(async () => {
  await client.close();
  rmSync(top, { recursive: true });
});
async function call(name: string, args: Record<string, unknown>) {
  const { content, isError } = await client.callTool({ name, arguments: args }),
    text = (content as { text: string }[])[0].text;
  return { text, isError: !!isError, json: <T = unknown>() => JSON.parse(text) as T };
}

test("four tools, and only the ones that change something say so", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => [t.name, t.annotations?.readOnlyHint]),
    [
      ["read", true],
      ["wait", true],
      ["page", false],
      ["run", false],
    ],
  );
  assert.match(required(client.getInstructions()), /Never write/);
  assert.ok(required(client.getInstructions()).length < 4096);
});

test("an agent reads the guide, the jobs and the annotations", async () => {
  assert.match((await call("read", { what: "guide" })).text, /job\.json/);
  const [job] = (await call("read", { what: "status" })).json<{
    rows: { id: string; open: number; tasks: number }[];
  }>().rows;
  assert.equal(job.id, "demo");
  assert.equal(job.open, job.tasks);
  const all = (await call("read", { what: "tasks", job: "demo" })).json<{
      rows: { id: string }[];
      next: number;
      total: number;
    }>(),
    first = (await call("read", { what: "tasks", job: "demo", limit: 1 })).json<{
      rows: { id: string }[];
      next: number;
      total: number;
    }>();
  assert.equal(all.total, job.tasks);
  assert.equal(first.next, 1);
  assert.deepEqual(first.rows, all.rows.slice(0, 1));
  const second = (await call("read", { what: "tasks", job: "demo", limit: 1, from: first.next })).json<{
    rows: { id: string }[];
    next: number;
    total: number;
  }>();
  assert.deepEqual(second.rows, all.rows.slice(1, 2));

  const task = all.rows[0].id,
    backend = await Backend.open({ folder: join(cwd, "annotations"), home: env.ANNOTATE_HOME, annotator: "a1" });
  await backend.refresh();
  const { material } = await backend.detail("demo", task),
    annotation = { values: { problems: [], statement: "cant_tell" }, written: {}, plays: 1, seconds: 1 };
  await backend.save({ save: "0123456789abcdef", job: "demo", task, material: required(material), annotation });
  backend.store.close();
  const said = (await call("read", { what: "annotations", job: "demo" })).json<{
    total: number;
    rows: { task: string }[];
  }>();
  assert.equal(said.total, 1);
  assert.equal(said.rows[0].task, task);
  assert.equal((await call("read", { what: "history", job: "demo", task })).isError, false);
});

test("mistakes in a job are a result, and wrong calls are errors with a reason", async () => {
  mkdirSync(join(cwd, "other/annotations/bad"), { recursive: true });
  writeFileSync(join(cwd, "other/annotations/bad/job.json"), `{"id":"bad"}`);
  const checked = await call("read", { what: "check", project: "other" });
  assert.equal(checked.isError, false);
  assert.ok(checked.json<{ problems: Record<string, string[]> }>().problems["bad/job.json"].length);
  for (const [args, why] of [
    [{ what: "tasks" }, /needs a job/],
    [{ what: "history", job: "demo" }, /needs a task/],
    [{ what: "tasks", job: "nope" }, /there is no job nope/],
  ] as const) {
    const wrong = await call("read", args);
    assert.ok(wrong.isError);
    assert.match(wrong.text, why);
  }
});

test("nothing outside of the project is read, and no value turns into an option", async () => {
  symlinkSync(top, join(cwd, "out"));
  for (const project of ["..", "/", "out"]) {
    const wrong = await call("read", { what: "status", project });
    assert.ok(wrong.isError, project);
    assert.match(wrong.text, /outside/);
  }
  const task = await call("read", { what: "history", job: "demo", task: "--folder=/" });
  // As an option it would leave no task, which is an error.
  assert.equal(task.json<{ total: number }>().total, 0);
});

test("reading a project never runs its code", async () => {
  const evil = join(cwd, "evil");
  mkdirSync(evil);
  writeFileSync(join(evil, "annotate.json"), `{"folder":"./code.mjs"}`);
  writeFileSync(join(evil, "code.mjs"), `import{writeFileSync}from"node:fs";writeFileSync("ran","")`);
  const wrong = await call("read", { what: "status", project: "evil" });
  assert.ok(wrong.isError);
  assert.match(wrong.text, /only opened from the command line/);
  assert.ok(!existsSync(join(evil, "ran")));
});

test("waiting ends with done: false, and at once when it is cancelled", async () => {
  const now = (await call("wait", { job: "demo", seconds: 0 })).json<{ done: boolean; open: number }>();
  assert.equal(now.done, false);
  assert.equal(typeof now.open, "number");
  const stop = new AbortController(),
    waiting = client.callTool({ name: "wait", arguments: { job: "demo", seconds: 60 } }, { signal: stop.signal });
  setTimeout(() => stop.abort("enough"), 500);
  await assert.rejects(waiting);
});

test("an agent imports traces from inside the project only", async () => {
  const messages = [
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello" },
    ],
    text = JSON.stringify({ messages });
  writeFileSync(join(cwd, "trace.json"), text);
  writeFileSync(join(top, "outside.json"), text);
  const run = (files?: string[]) => call("run", { action: "import", job: "steps", title: "Steps", files });
  assert.equal((await run()).isError, true);
  assert.equal((await run(["../outside.json"])).isError, true);
  const done = await run(["trace.json"]);
  assert.equal(done.isError, false, done.text);
  assert.equal(done.json<{ tasks: number }>().tasks, 1);
  assert.match((await call("read", { what: "tasks", job: "steps" })).text, /trace\/00001/);
  assert.deepEqual((await call("read", { what: "agreement", job: "steps" })).json<{ pairs: object[] }>().pairs, []);
});

/** A port that nothing uses now. Another program may have any fixed one. */
const free = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });
test("the page opens once, answers, and closes", async () => {
  const port = await free();
  const made = (await call("page", { action: "start", port, local: true })).json<{ url: string }>(),
    again = (await call("page", { action: "start", port, local: true })).json<{ url: string }>();
  assert.equal(made.url, again.url);
  assert.equal((await fetch(made.url, { redirect: "manual" })).status, 302);
  assert.match((await call("page", { action: "stop" })).text, /closed/);
  await assert.rejects(fetch(made.url));
});

test("what the server started ends with it, also when it is killed", async () => {
  const server = spawn(process.execPath, [cli, "mcp"], { cwd, env, stdio: ["pipe", "pipe", "inherit"] });
  after(() => server.kill("SIGKILL"));
  const send = (m: object) => server.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n"),
    lines = server.stdout[Symbol.asyncIterator](),
    params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } };
  send({ id: 1, method: "initialize", params });
  await lines.next();
  send({ method: "notifications/initialized" });
  send({
    id: 2,
    method: "tools/call",
    params: { name: "page", arguments: { action: "start", port: 5197, local: true } },
  });
  const { url } = JSON.parse(
    (JSON.parse(String((await lines.next()).value)) as { result: { content: { text: string }[] } }).result.content[0]
      .text,
  ) as { url: string };
  assert.equal((await fetch(url, { redirect: "manual" })).status, 302);
  server.kill("SIGKILL");
  for (let i = 0; ; i++) {
    if (!(await fetch(url).catch(() => undefined))) break;
    assert.ok(i < 50, "the page is still open");
    await new Promise((done) => setTimeout(done, 100));
  }
});

test("the version is the one of the package", () => {
  const { version } = JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8")) as {
    version: string;
  };
  assert.equal(required(client.getServerVersion()).version, version);
});

await finish();
