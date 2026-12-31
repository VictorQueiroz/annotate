import { required } from "../src/required.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { suite } from "./suite.ts";
import { Backend } from "../src/backend.ts";

const cwd = mkdtempSync(join(tmpdir(), "annotate-cli-")),
  env = { ...process.env, ANNOTATE_HOME: join(cwd, "home") },
  cli = join(import.meta.dirname, "../dist/cli.js"),
  fixture = join(import.meta.dirname, "../fixture");
const { test, finish } = suite();
after(() => rmSync(cwd, { recursive: true }));
const run = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8" });
  return { status, stderr, stdout, json: <T = unknown>() => JSON.parse(stdout) as T };
};
async function annotation(task: string, value: string, annotator = "a1") {
  const backend = await Backend.open({ folder: join(cwd, "annotations"), home: join(cwd, "home"), annotator });
  await backend.refresh();
  const { material } = await backend.detail("demo", task);
  const save = Math.random().toString(16).slice(2, 18).padEnd(16, "0"),
    values = { problems: [], statement: value };
  await backend.save({
    save,
    job: "demo",
    task,
    material: required(material),
    annotation: { values, written: {}, plays: 1, seconds: 1 },
  });
  backend.store.close();
}

test("wrong usage and missing things have their own exit codes", () => {
  assert.equal(run().status, 2);
  assert.equal(run("--help").status, 0);
  assert.equal(run("nope").status, 2);
  assert.equal(run("status", "--nope").status, 2);
  assert.equal(run("annotations").status, 2);
  assert.equal(run("sync").status, 2);
  const none = run("status", "--json");
  assert.equal(none.status, 1);
  assert.match((JSON.parse(none.stderr) as { error: string }).error, /no folder/);
  assert.match(run("guide").stdout, /job\.json/);
});

test("the job in the guide is right", () => {
  const guide = readFileSync(join(import.meta.dirname, "../GUIDE.md"), "utf8");
  mkdirSync(join(cwd, "guide/photos/media"), { recursive: true });
  writeFileSync(join(cwd, "guide/photos/job.json"), required(guide.match(/```json\n(\{\n  "id"[\s\S]*?)```/))[1]);
  writeFileSync(join(cwd, "guide/photos/media/041.jpg"), "x");
  const checked = run("check", "--folder", "guide");
  assert.equal(checked.status, 0, checked.stdout);
});

test("jobs are checked, followed and read", async () => {
  cpSync(join(fixture, "demo"), join(cwd, "annotations/demo"), { recursive: true });
  mkdirSync(join(cwd, "annotations/bad"));
  writeFileSync(join(cwd, "annotations/bad/job.json"), `{"id":"bad"}`);
  const checked = run("check", "--json");
  assert.equal(checked.status, 1);
  assert.deepEqual(checked.json<{ jobs: string[]; problems: Record<string, string[]> }>().jobs, ["demo"]);
  assert.ok(
    checked
      .json<{ jobs: string[]; problems: Record<string, string[]> }>()
      .problems["bad/job.json"].includes("job.title is missing"),
  );
  assert.match(run("wait", "bad").stderr, /job.title is missing/);
  rmSync(join(cwd, "annotations/bad"), { recursive: true });

  assert.equal(run("wait", "demo", "--timeout", "0").status, 3);
  await annotation("d2", "draft");
  await annotation("d1", "draft");
  await annotation("d1", "cant_tell");
  await annotation("d1", "draft", "a2");
  const [status] = run("status", "--json").json<{ jobs: { open: string[]; annotators: Record<string, number> }[] }>()
    .jobs;
  assert.deepEqual(status.open, ["d3"]);
  assert.deepEqual(status.annotators, { a1: 2, a2: 1 });
  const of = (...args: string[]) =>
    run("annotations", "demo", ...args)
      .json<(import("../src/jobs.ts").Saved & { counts: boolean })[]>()
      .map((x) => `${x.task} ${x.annotator} ${x.values.statement}`);
  assert.deepEqual(of(), ["d1 a1 cant_tell", "d1 a2 draft", "d2 a1 draft"]);
  assert.deepEqual(of("--annotator", "a2"), ["d1 a2 draft"]);
  assert.equal(
    run("annotations", "demo", "--all")
      .json<(import("../src/jobs.ts").Saved & { counts: boolean })[]>()
      .filter((x) => !x.counts).length,
    1,
  );

  // wait returns once a person has finished.
  const waiting = spawn(process.execPath, [cli, "wait", "demo", "--json"], { cwd, env });
  const ended = new Promise((done) => waiting.once("exit", done));
  await annotation("d3", "draft");
  assert.equal(await ended, 0);
});

test("a disabled task is not waited for", async () => {
  const at = join(cwd, "off/pics");
  mkdirSync(at, { recursive: true });
  const put = (tasks: object[]) =>
    writeFileSync(
      join(at, "job.json"),
      JSON.stringify({ id: "pics", title: "P", fields: [{ key: "t", ask: "?", type: "text" }], tasks }),
    );
  const all = (...args: string[]) => run(...args, "--folder", "off");
  put([{ id: "i" }]);
  assert.equal(all("wait", "pics", "--timeout", "0").status, 3);
  put([{ id: "i", disabled: "It is too dark" }]);
  assert.equal(all("wait", "pics", "--timeout", "0").status, 0);
  assert.match(all("status").stdout, /0 of 0, 1 disabled/);
  assert.equal(all("tasks", "pics").json<import("../src/jobs.ts").Task[]>()[0].disabled, "It is too dark");
  assert.deepEqual(all("tasks", "pics", "--open").json(), []);
});

test("a changed file opens its task again", async () => {
  const at = join(cwd, "media/pics");
  mkdirSync(at, { recursive: true });
  const tasks = [{ id: "i", media: [{ type: "image", file: "a.png" }] }];
  writeFileSync(
    join(at, "job.json"),
    JSON.stringify({ id: "pics", title: "P", fields: [{ key: "t", ask: "?", type: "text" }], tasks }),
  );
  assert.match(run("check", "--folder", "media").stdout, /a\.png is missing/);
  const material = async (text: string) => {
    writeFileSync(join(at, "a.png"), text);
    const backend = await Backend.open({ folder: join(cwd, "media"), home: join(cwd, "home") });
    await backend.refresh();
    return (await backend.detail("pics", "i")).material;
  };
  assert.notEqual(await material("one"), await material("two!"));
});

test("the steps of an agent are imported, and people are compared", async () => {
  const at = join(cwd, "agent"),
    folder = ["--folder", "agent/annotations"],
    say = (role: string, content: string) => ({ role, content });
  mkdirSync(join(at, "traces/deep"), { recursive: true });
  const talk = ["One?", "1", "Two?", "2"].map((t, n) => say(n % 2 ? "assistant" : "user", t));
  writeFileSync(join(at, "traces/deep/run-1.json"), JSON.stringify({ messages: talk }));
  writeFileSync(join(at, "traces/other.json"), "{}");
  assert.equal(run("import", "steps", ...folder).status, 2);
  assert.equal(run("import", "steps", "agent/traces", "--steps", "nope", ...folder).status, 2);
  assert.equal(run("import", "steps", "agent/none", ...folder).status, 1);
  const done = run("import", "steps", "agent/traces", "--json", ...folder);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(done.json<{ tasks: number; unknown: string[] }>().tasks, 2);
  assert.match(done.json<{ tasks: number; unknown: string[] }>().unknown[0], /other\.json$/);
  assert.equal(run("check", ...folder).status, 0);
  const nobody = run("agreement", "steps", ...folder);
  assert.equal(nobody.status, 3);
  assert.match(nobody.stdout, /second person/);
  for (const [who, step] of [
    ["a1", "right"],
    ["a2", "wrong"],
  ] as const) {
    const b = await Backend.open({ folder: join(at, "annotations"), home: join(cwd, "home"), annotator: who });
    await b.refresh();
    const { material } = await b.detail("steps", "run-1/00001"),
      annotation = { values: { step }, written: {}, plays: 0, seconds: 1 };
    await b.save({
      save: who.repeat(8),
      job: "steps",
      task: "run-1/00001",
      material: required(material),
      annotation,
    });
    b.store.close();
  }
  const compared = run("agreement", "steps", ...folder);
  assert.equal(compared.status, 0);
  assert.match(compared.stdout, /the same on 0 of 1/);
  assert.match(compared.stdout, /run-1\/00001 {2}a1: right, a2: wrong/);
});

test("settings come from annotate.json, and sync conflicts have their own exit code", () => {
  const file = join(cwd, "annotate.json"),
    job = join(cwd, "annotations/demo/job.json"),
    far = join(cwd, "far/demo/job.json");
  writeFileSync(file, JSON.stringify({ remote: "folder:far" }));
  assert.equal(run("sync").status, 0);
  writeFileSync(job, readFileSync(job, "utf8") + "\n");
  writeFileSync(far, readFileSync(far, "utf8") + "\n\n");
  const conflict = run("sync", "--json");
  assert.equal(conflict.status, 4);
  assert.deepEqual(conflict.json<{ conflicts: string[] }>().conflicts, ["demo/job.json"]);
  assert.equal(run("sync", "--prefer", "local").status, 0);
  assert.equal(readFileSync(job, "utf8"), readFileSync(far, "utf8"));
  writeFileSync(file, JSON.stringify({ remoet: "x" }));
  assert.match(run("status").stderr, /unknown setting: remoet/);
  rmSync(file);
});

await finish();
