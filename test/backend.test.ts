import { required } from "../src/required.ts";
// The backend without its server: the index, large jobs, downloads on demand, labels, audits and reports.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { suite } from "./suite.ts";
import { Backend, type BackendOptions } from "../src/backend.ts";
import { openStorage } from "../src/storage.ts";

const top = mkdtempSync(join(tmpdir(), "annotate-backend-")),
  closing: (() => void)[] = [];
const { test, finish } = suite();
after(() => {
  closing.forEach((c) => c());
  rmSync(top, { recursive: true });
});
const write = (name: string, value: unknown) => {
  mkdirSync(dirname(join(top, name)), { recursive: true });
  writeFileSync(join(top, name), typeof value === "string" ? value : JSON.stringify(value));
};
const listen = async (answer: (...args: Parameters<RequestListener>) => Promise<unknown>) => {
  const server = createServer((r, w) => {
    answer(r, w).catch((e: Error) => w.destroy(e));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closing.push(() => (server.closeAllConnections(), server.close()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
async function open(folder: string, o: Partial<BackendOptions> = {}) {
  const b = await Backend.open({ folder: join(top, folder), home: join(top, "home"), ...o });
  closing.push(() => b.store.close());
  await b.refresh();
  return b;
}
const tone = {
  key: "tone",
  ask: "Tone?",
  type: "choice",
  options: [
    { value: "good", label: "Good" },
    { value: "bad", label: "Bad" },
  ],
};
let saves = 0;
async function annotation(b: Backend, job: string, task: string, value: string) {
  const { material } = await b.detail(job, task),
    save = (++saves).toString(16).padStart(16, "0");
  return b.save({
    save,
    job,
    task,
    material: required(material),
    annotation: { values: { tone: value }, written: {}, plays: 0, seconds: 1 },
  });
}

test("a person's latest annotation counts, only for what they saw, and the index can be lost", async () => {
  const job = (words: string) => ({
    id: "j",
    title: "J",
    fields: [tone],
    tasks: [
      { id: "a", text: [{ words }] },
      { id: "b", text: [{ words: "b" }] },
    ],
  });
  write("one/j/job.json", job("first"));
  const b = await open("one"),
    values = (x = b) => [...x.store.current("j")].map((s) => `${s.task} ${s.values.tone}`);
  await annotation(b, "j", "a", "good");
  await annotation(b, "j", "a", "bad");
  await annotation(b, "j", "b", "good");
  assert.deepEqual(values(), ["a bad", "b good"]);
  write("one/j/job.json", job("another text"));
  await b.refresh();
  assert.deepEqual(values(), ["b good"]);
  assert.deepEqual(b.overview().jobs[0].annotated, 1);
  assert.deepEqual(
    (await b.page("j", { show: "open" }, 0, 10)).rows.map((r) => r.id),
    ["a"],
  );
  write("one/j/job.json", job("first"));
  await b.refresh();
  assert.deepEqual(values(), ["a bad", "b good"], "the old annotation counts again for the old text");

  b.store.close();
  closing.pop();
  for (const f of readdirSync(join(top, "home/index"))) writeFileSync(join(top, "home/index", f), "broken");
  assert.deepEqual(values(await open("one")), ["a bad", "b good"]);
});

test("files from before version 0.3 are read as they are, and their annotations still count", async () => {
  const items = [{ id: "a", text: [{ words: "a" }] }, { id: "b" }];
  write("old/j/job.json", { id: "j", title: "J", source: "s", fields: [tone], items });
  // The material as the old version made it.
  const material = createHash("sha256")
    .update(JSON.stringify(["s", undefined, [tone], items[0]]))
    .digest("hex")
    .slice(0, 16);
  const old = { save: "ab", job: "j", item: "a", material, source: "s", annotator: "a1", at: "2026-01-01T00:00:00Z" };
  write("old/j/answers/1-ab.json", { ...old, values: { tone: "good" }, written: {}, plays: 0, seconds: 1 });
  write("old/k/job.json", { id: "k", title: "K", fields: [tone] });
  write("old/k/items/x/1.json", { title: "one" });
  write("old/k/items/2.json", { title: "old" });
  write("old/k/tasks/2.json", { title: "new" });
  const b = await open("old");
  assert.deepEqual([...b.store.problems()], []);
  assert.equal(required((await b.detail("j", "a")).annotation).values.tone, "good");
  assert.equal((await b.first("j")).id, "b");
  assert.deepEqual(
    (await b.page("k", {}, 0, 9)).rows.map((r) => [r.id, r.title]),
    [
      ["2", "new"],
      ["x/1", "one"],
    ],
  );
  await annotation(b, "j", "a", "bad");
  assert.equal(readdirSync(join(top, "old/j/annotations")).length, 1);
  assert.equal((await b.history("j", "a")).length, 2);
});

test("a changed question or file opens its task again, and the history says why", async () => {
  const job = (ask: string) => ({
    id: "j",
    title: "J",
    fields: [{ ...tone, ask }],
    tasks: [{ id: "a", media: [{ type: "audio", file: "media/a.wav" }] }],
  });
  write("history/j/job.json", job("Tone?"));
  write("history/j/media/a.wav", "first sound");
  const b = await open("history"),
    first = await annotation(b, "j", "a", "good");

  write("history/j/job.json", job("Which tone?"));
  await b.refresh();
  let d = await b.detail("j", "a");
  assert.equal(d.annotation, null);
  assert.deepEqual([d.given, d.reopened], [1, { at: first.at, changes: ["The question was “Tone?”"] }]);
  assert.equal(b.overview().jobs[0].annotated, 0);
  const changed = async () => (await b.page("j", { show: "changed" }, 0, 9)).rows.map((r) => [r.id, r.changed]);
  assert.equal(b.overview().jobs[0].changed, 1);
  assert.deepEqual(await changed(), [["a", true]]);
  assert.deepEqual((await b.page("j", { show: "changed", search: "nothing" }, 0, 9)).rows, []);
  const second = await annotation(b, "j", "a", "bad");

  assert.equal(b.overview().jobs[0].changed, 0);
  assert.deepEqual(await changed(), []);

  write("history/j/media/a.wav", "other sound");
  // The page still has the task as it was, and nobody has looked at the folder since.
  await assert.rejects(b.media("j", "a", 0, second.material), /has changed/);
  await assert.rejects(
    b.save({ ...first, save: "f".repeat(16), material: second.material, annotation: first }),
    /has changed/,
  );
  d = await b.detail("j", "a");
  assert.deepEqual(d.reopened, { at: second.at, changes: ["The recording “media/a.wav” has other content"] });
  assert.equal(d.files[0], createHash("sha256").update("other sound").digest("hex"));
  const past = await b.history("j", "a");
  assert.deepEqual(
    past.map((p) => [p.values.tone, p.current, required(p.seen).fields[0].ask, p.changes.length]),
    [
      ["bad", false, "Which tone?", 1],
      ["good", false, "Tone?", 2],
    ],
  );
  write("history/j/media/a.wav", "first sound");
  assert.equal(
    required((await b.detail("j", "a")).annotation).values.tone,
    "bad",
    "it counts again for the same content",
  );

  // Files that somebody changed by hand are not shown as the person's.
  const [name] = readdirSync(join(top, "history/j/annotations")).sort().slice(-1),
    text = readFileSync(join(top, "history/j/annotations", name), "utf8");
  write(`history/j/annotations/${name}`, text.replace('"bad"', '"good"'));
  await b.refresh();
  assert.match([...b.store.problems()].join(), /was changed after the person saved it/);
  assert.equal((await b.history("j", "a")).length, 1);
});

test("a task can name the exact file it was made for", async () => {
  const sha256 = createHash("sha256").update("right").digest("hex");
  write("exact/j/job.json", {
    id: "j",
    title: "J",
    fields: [tone],
    tasks: [{ id: "a", media: [{ type: "audio", file: "a.wav", sha256 }] }],
  });
  write("exact/j/a.wav", "right");
  const b = await open("exact"),
    d = await b.detail("j", "a");
  write("exact/j/a.wav", "wrong");
  assert.match(required((await b.detail("j", "a")).problem), /is not the file this task was made for/);
  assert.equal((await b.first("j")).id, "a");
  await assert.rejects(
    b.save({
      save: "e".repeat(16),
      job: "j",
      task: "a",
      material: required(d.material),
      annotation: { values: { tone: "good" }, written: {}, plays: 0, seconds: 1 },
    }),
    (e: Error) => e.constructor.name === "Refused" && /is not the file/.test(e.message),
  );
});

for (const filed of [false, true])
  test(`tasks have categories and relations (${filed ? "files" : "one list"})`, async () => {
    const at = filed ? "steps-files" : "steps",
      tasks = [
        { id: "a-last", category: "review", relations: [{ kind: "after", task: "turn" }] },
        { id: "free" },
        { id: "turn", category: "speech/turns", relations: [{ kind: "part", task: "whole" }] },
        { id: "whole", category: "speech", relations: [{ kind: "related", task: "free", as: "same speaker" }] },
      ],
      categories = [
        { id: "speech", title: "Speech", intro: "Listen.", categories: [{ id: "turns", title: "Turns" }] },
        { id: "review", title: "Review" },
      ],
      job = (o: object = {}) => ({ id: "j", title: "J", fields: [tone], categories, ...(!filed && { tasks }), ...o });
    write(`${at}/j/job.json`, job());
    if (filed) for (const { id, ...t } of tasks) write(`${at}/j/tasks/${id}.json`, t);
    const b = await open(at),
      ids = async (scope: object) => (await b.page("j", scope, 0, 9)).rows.map((r) => r.id);
    assert.deepEqual([...b.store.problems()], []);
    assert.deepEqual(await ids({}), ["free", "whole", "turn", "a-last"], "in the order of the categories");
    assert.deepEqual(await ids({ category: "speech" }), ["whole", "turn"]);
    assert.deepEqual(await ids({ category: "speech/turns", show: "open" }), ["turn"]);
    const of = (id: string) => b.detail("j", id);
    assert.deepEqual((await of("whole")).relations, [
      { kind: "related", task: "free", as: "same speaker", back: false, title: null, annotated: false },
      { kind: "part", task: "turn", as: undefined, back: true, title: null, annotated: false },
    ]);

    assert.deepEqual((await of("a-last")).waiting, ["turn"]);
    const waits = async () => (await b.page("j", {}, 0, 9)).rows.filter((r) => r.waiting).map((r) => r.id);
    assert.deepEqual(await waits(), ["a-last"]);
    assert.deepEqual(b.store.nextOpen("j", { annotator: "a1" }, undefined, 9), ["free", "whole", "turn"]);
    await assert.rejects(annotation(b, "j", "a-last", "good"), /comes after "turn"/);
    await annotation(b, "j", "turn", "good");
    assert.deepEqual((await of("a-last")).waiting, []);
    assert.deepEqual(await waits(), []);
    await annotation(b, "j", "a-last", "good");
    assert.deepEqual(
      b.overview().jobs[0].categories.map((c) => [c.path, c.annotated, c.tasks]),
      [
        ["speech", 1, 2],
        ["speech/turns", 1, 1],
        ["review", 1, 1],
      ],
    );
    assert.deepEqual(await ids({ category: "speech", show: "annotated" }), ["turn"]);

    // Sorting the tasks anew does not make anybody do them again.
    if (filed) write(`${at}/j/tasks/turn.json`, { category: "review" });
    else write(`${at}/j/job.json`, job({ tasks: [{ id: "turn", category: "review" }] }));
    await b.refresh();
    assert.equal(required((await of("turn")).annotation).values.tone, "good");
    assert.equal((await of("turn")).reopened, null);

    const circle = [
      { id: "x", relations: [{ kind: "after", task: "y" }] },
      { id: "y", relations: [{ kind: "after", task: "x" }] },
      { id: "z", relations: [{ kind: "part", task: "gone" }] },
    ];
    if (filed) for (const { id, ...t } of circle) write(`${at}/j/tasks/${id}.json`, t);
    else write(`${at}/j/job.json`, job({ tasks: circle }));
    await b.refresh();
    const wrong = [...b.store.problems()].join();
    assert.match(wrong, /wait for each other: "x", "y"/);
    assert.match(wrong, /relation to "gone", which does not exist/);
    write(`${at}/j/job.json`, job({ tasks: [{ id: "q", category: "speech/none" }] }));
    await b.refresh();
    assert.match([...b.store.problems()].join(), /which the job does not have/);
  });

test("images and recordings are kept by their content", async () => {
  const files = [
    { key: "proof", ask: "Show it", type: "files" },
    {
      key: "parts",
      ask: "Where?",
      type: "sections",
      optional: true,
      fields: [tone, { key: "clip", ask: "Better take", type: "files", optional: true }],
    },
  ];
  write("files/j/job.json", {
    id: "j",
    title: "J",
    fields: files,
    tasks: [{ id: "a", media: [{ type: "audio", file: "a.wav" }] }],
  });
  write("files/j/a.wav", "sound");
  mkdirSync(join(top, "files-far"));
  const remote = await openStorage("folder:files-far", top),
    b = await open("files", { remote, address: "folder:files-far", later: true }),
    png = Buffer.from("\x89PNG\r\n\x1a\n picture", "latin1"),
    wav = Buffer.from("RIFF1234WAVE sound");
  const image = await b.attach("j", "me.png", png),
    sound = await b.attach("j", "take 2.wav", wav);
  assert.deepEqual([image.type, sound.type, sound.name], ["image", "audio", "take 2.wav"]);
  assert.deepEqual(await b.attach("j", "me.png", png), image);
  await assert.rejects(b.attach("j", "a.svg", Buffer.from("<svg onload=alert(1)>")), /only images and recordings/);
  const { material } = await b.detail("j", "a");
  const save = (values: object) =>
    b.save({
      save: (++saves).toString(16).padStart(16, "0"),
      job: "j",
      task: "a",
      material: required(material),
      annotation: { values, written: {}, plays: 0, seconds: 1 } as never,
    });
  await assert.rejects(save({}), /Add a file/);
  await assert.rejects(save({ proof: [{ ...image, file: "../job.json" }] }), /is not here/);
  await assert.rejects(save({ proof: [image], parts: [{ from: 1, to: 1, values: {} }] }), /start before its end/);
  await assert.rejects(
    save({ proof: [image], parts: [{ from: 1, to: 2, values: {} }] }),
    /Section 1: choose an answer/,
  );
  const saved = await save({
    proof: [image],
    parts: [
      { from: 3, to: 4.5, values: { tone: "bad" }, written: {} },
      { from: 0.1234567891, to: 2, values: { tone: "good", clip: [sound] } },
    ],
  });
  assert.deepEqual(saved.values.parts, [
    { from: 0.123457, to: 2, values: { tone: "good", clip: [sound] }, written: {} },
    { from: 3, to: 4.5, values: { tone: "bad", clip: [] }, written: {} },
  ]);
  for (let i = 0; !existsSync(join(top, "files-far/j", sound.file)); i++) {
    assert.ok(i < 50, "files are sent at once");
    await new Promise((done) => setTimeout(done, 20));
  }

  // Another computer has the annotation, and gets the file when somebody opens it.
  mkdirSync(join(top, "files-near"));
  await b.sync();
  const c = await open("files-near", { remote, address: "folder:files-far", later: true, home: join(top, "home2") });
  await c.sync();
  await c.refresh();
  assert.ok(!existsSync(join(top, "files-near/j", sound.file)));
  assert.ok(await c.attached("j", sound.file));
  assert.deepEqual(readFileSync(join(top, "files-near/j", sound.file)), wav);
  write(`files-near/j/${sound.file}`, "something else");
  await assert.rejects(c.attached("j", sound.file), /was changed after it was added/);
});

test("a large job has a file for each task, and one bad file blocks only its task", async () => {
  write("many/big/job.json", { id: "big", title: "Big", fields: [tone] });
  for (let i = 0; i < 1200; i++)
    write(`many/big/tasks/${i % 3}/${String(i).padStart(4, "0")}.json`, { text: [{ words: `Task number ${i}` }] });
  write("many/big/tasks/0/0003.json", "{");
  const b = await open("many");
  const all = await b.page("big", {}, 1100, 50);
  assert.deepEqual([all.total, all.rows.length], [1200, 50]);
  assert.equal(b.overview().jobs[0].tasks, 1200);
  assert.match([...b.store.problems()][0][0], /0003/);
  const found = await b.page("big", { search: "number 77" }, 0, 100);
  assert.deepEqual(found.total, 11);

  const first = await b.detail("big", required((await b.first("big")).id), { ahead: 3 });
  assert.deepEqual([first.id, first.at, first.before, first.after], ["0/0000", 0, null, "0/0003"]);
  assert.deepEqual(
    first.next.map((n) => n.id),
    ["0/0006", "0/0009", "0/0012"],
    "the bad task is left out",
  );
  await annotation(b, "big", "0/0006", "good");
  assert.equal((await b.page("big", { show: "annotated" }, 0, 10)).rows[0].title, "Task number 6");
  assert.equal((await b.page("big", { show: "open" }, 0, 10)).total, 1199);
  rmSync(join(top, "many/big/tasks/1"), { recursive: true });
  await b.refresh();
  assert.equal(b.overview().jobs[0].tasks, 800);
  await assert.rejects(b.detail("big", "1/0001"), /no longer exists/);
  await assert.rejects(b.detail("big", "../../one/j/job"), /no longer exists/);
});

test("tasks stay in the remote and in Git LFS until somebody opens them", async () => {
  const picture = Buffer.from("a large picture"),
    oid = createHash("sha256").update(picture).digest("hex"),
    pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${picture.length}\n`;
  write("far/p/job.json", { id: "p", title: "P", fields: [tone] });
  write("far/p/tasks/1.json", { media: [{ type: "image", file: "media/1.png" }] });
  write("far/p/tasks/2.json", { media: [{ type: "image", file: "media/2.png" }] });
  write("far/p/media/1.png", "small");
  write("far/p/media/2.png", pointer);
  let asked = 0;
  const lfs = await listen(async (r, w) => {
    const body = Buffer.concat(await r.toArray()).toString();
    if (r.url === "/file") {
      w.end(picture);
      return;
    }
    asked++;
    assert.equal(r.url, "/objects/batch");
    const objects = (JSON.parse(body) as { objects: object[] }).objects.map((o: object) => ({
      ...o,
      actions: { download: { href: `${lfs}/file` } },
    }));
    w.setHeader("content-type", "application/vnd.git-lfs+json").end(JSON.stringify({ objects }));
  });
  mkdirSync(join(top, "near"));
  const remote = await openStorage("folder:far", top),
    b = await open("near", { remote, address: "folder:far", later: true, lfs });
  await b.sync();
  await b.refresh();
  assert.deepEqual(readdirSync(join(top, "near/p")), ["job.json"]);
  assert.deepEqual(
    (await b.page("p", {}, 0, 10)).rows.map((r) => r.state),
    ["remote", "remote"],
  );

  const one = await b.detail("p", "1", { download: true });
  assert.equal(one.state, "here");
  assert.equal(readFileSync(join(top, "near/p/media/1.png"), "utf8"), "small");
  assert.ok(!existsSync(join(top, "near/p/tasks/2.json")), "only the opened task came");
  assert.equal(asked, 0);
  await b.download("p", ["2"]);
  assert.deepEqual(readFileSync(join(top, "near/p/media/2.png")), picture);
  assert.equal(asked, 1);
  const { material } = await b.detail("p", "2");
  writeFileSync(join(top, "near/p/media/2.png"), pointer);
  await b.refresh();
  assert.deepEqual([(await b.detail("p", "2")).state, asked], ["lfs", 1]);
  await b.download("p", ["2"]);
  assert.equal((await b.detail("p", "2")).material, material);
  // The downloaded picture must not replace the pointer in the remote.
  let reads = 0;
  const read = remote.read;
  remote.read = (name) => (reads++, read.call(remote, name));
  await b.sync();
  assert.equal(readFileSync(join(top, "far/p/media/2.png"), "utf8"), pointer);
  assert.equal(reads, 0, "downloaded files are not read a second time");

  await annotation(b, "p", "1", "good");
  for (let i = 0; !existsSync(join(top, "far/p/annotations")); i++) {
    assert.ok(i < 50, "an annotation is sent at once");
    await new Promise((done) => setTimeout(done, 50));
  }
});

test("a disabled task is left out until it is enabled again, and keeps its annotations", async () => {
  const plain = ["a", "b", "c", "d"].map((id) => ({ id, category: "x" }) as Record<string, unknown>);
  plain[2].relations = [{ kind: "after", task: "b" }];
  const head = { title: "J", categories: [{ id: "x", title: "X" }], fields: [tone] };
  /** Writes both forms of a job: all tasks in one file, and a file for each. */
  const put = (off: Record<string, string>) => {
    const tasks = plain.map((t) => ({ ...t, ...(off[t.id as string] && { disabled: off[t.id as string] }) }));
    write("off/one/job.json", { id: "one", ...head, tasks });
    for (const { id, ...t } of tasks as Record<string, unknown>[]) write(`off/many/tasks/${id}.json`, t);
  };
  write("off/many/job.json", { id: "many", ...head });
  put({});
  const b = await open("off");
  const kept = new Map<string, string | null>();
  for (const job of ["one", "many"]) {
    await annotation(b, job, "a", "good");
    kept.set(job, (await b.detail(job, "a")).material);
    assert.deepEqual((await b.detail(job, "c")).waiting, ["b"]);
  }
  put({ a: "Too dark", b: "Silent" });
  await b.refresh();
  for (const job of ["one", "many"]) {
    const info = required(b.overview().jobs.find((j) => j.id === job));
    assert.deepEqual([info.tasks, info.annotated, info.changed, info.disabled], [2, 0, 0, 2]);
    assert.deepEqual([info.categories[0].tasks, info.categories[0].annotated], [2, 0]);
    const ids = async (show: "all" | "open" | "annotated" | "changed" | "disabled", more = {}) => {
      const page = await b.page(job, { show, ...more }, 0, 10);
      assert.equal(page.total, page.rows.length, show);
      return page.rows.map((r) => r.id).join("");
    };
    assert.equal(await ids("all"), "abcd");
    assert.equal(await ids("open"), "cd");
    assert.equal(await ids("annotated"), "");
    assert.equal(await ids("changed"), "");
    assert.equal(await ids("disabled"), "ab");
    assert.equal(await ids("disabled", { category: "x", search: "b" }), "b");
    assert.deepEqual(await b.first(job), { id: "c", open: true }, "c does not wait for b any more");

    const a = await b.detail(job, "a", { ahead: 5 });
    assert.deepEqual([a.disabled, a.material, a.annotation?.values.tone], ["Too dark", kept.get(job), "good"]);
    assert.deepEqual(
      a.next.map((n) => n.id),
      ["c", "d"],
    );
    assert.deepEqual([...b.store.current(job)], []);
    await assert.rejects(annotation(b, job, "a", "bad"), /disabled: Too dark/);
    await annotation(b, job, "c", "good");
    await annotation(b, job, "d", "good");
    assert.deepEqual(await b.first(job), { id: "c", open: false }, "a review starts with a task that counts");
  }
  put({ a: "1", b: "2", c: "3", d: "4" });
  await b.refresh();
  assert.deepEqual([b.overview().jobs[0].tasks, await b.first("one")], [0, { id: "a", open: false }]);
  put({});
  await b.refresh();
  for (const { tasks, annotated, changed, disabled } of b.overview().jobs)
    assert.deepEqual([tasks, annotated, changed, disabled], [4, 3, 0, 0], "what was said counts again");
});

test("labels and audits leave disabled tasks out", { timeout: 60_000 }, async () => {
  const model = await listen(async (r, w) => {
    const reply = (o: object) => {
      w.setHeader("content-type", "application/json").end(JSON.stringify(o));
    };
    if (r.url === "/v1/models") return reply({ data: [{ id: "tiny" }] });
    const { response_format } = JSON.parse(Buffer.concat((await r.toArray()) as Buffer[]).toString()) as {
      messages: { content: string }[];
      response_format: { json_schema: { schema: { properties: { tone: { type: string } } } } };
    };
    const sure = response_format.json_schema.schema.properties.tone.type === "integer";
    reply({ choices: [{ message: { content: JSON.stringify({ tone: sure ? 90 : "good" }) } }] });
  });
  const put = (off: string[]) =>
    write("offs/s/job.json", {
      id: "s",
      title: "S",
      fields: [tone],
      tasks: Array.from({ length: 12 }, (_, i) => `t${i}`).map((id) => ({
        id,
        text: [{ words: id }],
        ...(off.includes(id) && { disabled: "Not needed" }),
      })),
    });
  put(["t0"]);
  const b = await open("offs");
  assert.equal((await b.label("s", { model })).done, 11);
  put(["t0", "t1"]);
  await b.refresh();
  const audit = await b.audit("s", { budget: 100 });
  assert.deepEqual([audit.tasks, audit.picks.length], [10, 10], "only what is enabled can be picked");
  await annotation(b, "s", "t2", "good");
  const info = () => {
    const [a] = b.overview().jobs[0].audits,
      r = b.report("s");
    return [a.annotated, a.tasks, r.disabled, r.complete];
  };
  assert.deepEqual(info(), [1, 10, 0, false]);
  // One that is annotated already still counts in the check. One that is not leaves a hole.
  put(["t0", "t1", "t2"]);
  await b.refresh();
  assert.deepEqual(info(), [1, 10, 0, false]);
  for (const p of audit.picks) if (p.task !== "t2" && p.task !== "t3") await annotation(b, "s", p.task, "good");
  put(["t0", "t1", "t2", "t3"]);
  await b.refresh();
  assert.deepEqual(info(), [9, 9, 1, false]);
  assert.equal((await b.first("s", audit.id)).open, false);
  put(["t0", "t1", "t2"]);
  await b.refresh();
  await annotation(b, "s", "t3", "good");
  assert.deepEqual(info(), [10, 10, 0, true]);
});

test("a model labels, a person checks a sample, and the report corrects the model", { timeout: 60_000 }, async () => {
  // The draw is fixed, because a 95% margin misses the truth now and then. audit.test.ts checks how often.
  // Three of ten texts are bad. The model misses a third of those, and is less sure about them.
  const isBad = (i: number) => i % 10 < 3,
    tasks = Array.from({ length: 300 }, (_, i) => ({
      id: `t${String(i).padStart(3, "0")}`,
      text: [{ words: `Text ${i}.` }],
    }));
  write("study/s/job.json", {
    id: "s",
    title: "S",
    fields: [tone],
    tasks: [...tasks, { id: "v", video: { youtube: "x", clip: [1, 2] } }],
  });
  let calls = 0;
  const model = await listen(async (r, w) => {
    const reply = (o: object) => {
      w.setHeader("content-type", "application/json").end(JSON.stringify(o));
    };
    if (r.url === "/v1/models") return reply({ data: [{ id: "maker/tiny" }] });
    calls++;
    const { messages, response_format } = JSON.parse(Buffer.concat((await r.toArray()) as Buffer[]).toString()) as {
        messages: { content: string }[];
        response_format: { json_schema: { schema: { properties: { tone: { type: string } } } } };
      },
      i = Number(required(messages[1].content.match(/Text (\d+)/))[1]),
      missed = i % 10 === 0;
    const sure = response_format.json_schema.schema.properties.tone.type === "integer";
    const tone = sure ? (missed ? 55 : 95) : isBad(i) && !missed ? "bad" : "good";
    reply({ choices: [{ message: { content: JSON.stringify({ tone }) } }] });
  });
  const b = await open("study", { annotator: "vic" });
  await assert.rejects(b.audit("s"), /Run annotate label first/);
  await assert.rejects(b.label("s", { model: "https://api.example.com" }), /has to run on this computer/);

  const part = await b.label("s", { model, limit: 40 });
  assert.deepEqual([part.done, part.total, part.model], [40, 40, "tiny"]);
  const rest = await b.label("s", { model });
  assert.deepEqual([rest.done, rest.unable], [261, 1], "it goes on where it stopped, and never guesses about a clip");
  assert.equal(calls, 600);
  assert.equal((await b.label("s", { model })).done, 0);
  assert.equal(b.overview().jobs[0].annotated, 0, "labels are not annotations");

  await assert.rejects(b.audit("s", { question: "nope" }), /no choice question/);
  const audit = await b.audit("s", { budget: 80, seed: "a fixed draw" }),
    { picks } = audit;
  assert.ok(picks.length > 50 && picks.length < 110, String(picks.length));
  assert.equal(audit.tasks, 301, "the clip nobody labelled can be picked too");
  const [info] = b.overview().jobs[0].audits;
  assert.deepEqual([info.tasks, info.annotated], [picks.length, 0]);
  const list = await b.page("s", { audit: audit.id }, 0, 1000);
  assert.deepEqual(
    list.rows.map((r) => r.id),
    picks.map((p) => p.task),
  );
  const seen = JSON.stringify([b.overview(), list, await b.detail("s", picks[0].task, { audit: audit.id, ahead: 5 })]);
  assert.ok(!/"chance"|"confidence"|"said"/.test(seen), "a person must not see what the model said");

  const truth = (task: string) => (task !== "v" && isBad(Number(task.slice(1))) ? "bad" : "good");
  for (let id = (await b.first("s", audit.id)).id ?? undefined, n = 0; n < picks.length; n++) {
    assert.equal(b.report("s").complete, false);
    assert.deepEqual(b.report("s").values, [], "no numbers before the end");
    const next = b.store.nextOpen("s", { annotator: "vic", audit: audit.id }, id, 2).filter((x) => x !== id);
    const { material } = await b.detail("s", required(id));
    const save = (++saves).toString(16).padStart(16, "0"),
      plays = id === "v" ? 1 : 0;
    await b.save({
      save,
      job: "s",
      task: required(id),
      material: required(material),
      annotation: { values: { tone: truth(required(id)) }, written: {}, plays, seconds: 1 },
    });
    id = next[0];
  }
  const report = b.report("s"),
    bad = required(report.values.find((v) => v.value === "bad"));
  assert.equal(report.complete, true);
  assert.ok(Math.abs(bad.model - 60 / 301) < 1e-9, "the model alone says 20%");
  assert.ok(bad.estimate.low <= 90 / 301 && 90 / 301 <= bad.estimate.high, JSON.stringify(bad));
  assert.ok(required(report.agreement).low <= 270 / 301 && 270 / 301 <= required(report.agreement).high);
  assert.ok(report.mistakes.every((m) => m.person !== m.model));

  // An annotation changed after the numbers were shown does not change them.
  const again = required(picks.find((p) => p.task !== "v")).task;
  await annotation(b, "s", again, truth(again) === "good" ? "bad" : "good");
  assert.deepEqual(b.report("s").values, report.values);
});

await finish();
