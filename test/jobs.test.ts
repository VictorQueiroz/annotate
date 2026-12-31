import { required } from "../src/required.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { accept, type Task, type Job } from "../src/jobs.ts";
import { mistakes } from "../src/validate.ts";

const job: Job = {
  id: "demo",
  title: "Demo",
  fields: [
    { key: "wrong", ask: "?", type: "flags", options: [{ value: "clip", label: "No clip", noClip: true }] },
    { key: "pick", ask: "?", type: "choice", options: [{ value: "own", label: "Own", write: true }] },
  ],
  tasks: [
    { id: "a", options: { pick: [{ value: "draft", label: "Draft" }] } },
    { id: "b", video: { youtube: "x", clip: [1, 2] }, options: { pick: [{ value: "draft", label: "Draft" }] } },
  ],
};
const [a, b] = job.tasks as [Task, Task];
const annotation = (pick: unknown, more = {}) => ({ values: { pick }, written: {}, plays: 0, seconds: 1, ...more });

await test("an annotation keeps only known fields", () => {
  assert.deepEqual(accept(job, a, { ...annotation("draft", { written: { pick: "x" } }), extra: 1 }), {
    values: { wrong: [], pick: "draft" },
    written: {},
    plays: 0,
    seconds: 1,
  });
});
await test("incomplete and unknown annotations are refused", () => {
  assert.throws(() => accept(job, a, null), /Choose an answer/);
  assert.throws(() => accept(job, a, annotation("other")), /unknown option/);
  assert.throws(() => accept(job, a, annotation(["draft"])), /wrong form/);
  assert.throws(() => accept(job, a, annotation(5)), /wrong form/);
  assert.throws(() => accept(job, a, annotation("own", { written: { pick: "  " } })), /Write your text/);
  assert.equal(accept(job, a, annotation("own", { written: { pick: " Mine " } })).written.pick, "Mine");
  assert.throws(() => accept(job, a, annotation("own", { written: { pick: "x".repeat(10_001) } })), /longer/);
});
await test("a clip must be played unless it is reported as broken", () => {
  assert.throws(() => accept(job, b, annotation("draft")), /Play the clip/);
  accept(job, b, annotation("draft", { plays: 1 }));
  accept(job, b, { ...annotation("draft"), values: { pick: "draft", wrong: ["clip"] } });
});
await test("a text is required unless it is optional", () => {
  const written: Job = { ...job, fields: [{ key: "t", ask: "?", type: "text" }], tasks: [{ id: "a" }] };
  assert.deepEqual(mistakes(written), []);
  assert.throws(() => accept(written, required(written.tasks)[0], { values: { t: " " } }), /Write your text/);
  assert.equal(accept(written, required(written.tasks)[0], { values: { t: " x " } }).values.t, "x");
  written.fields[0].optional = true;
  assert.equal(accept(written, required(written.tasks)[0], {}).values.t, "");
});
await test("mistakes in a job are listed together", () => {
  assert.deepEqual(mistakes(job), []);
  assert.deepEqual(mistakes(null), ["job must be an object"]);
  const found = mistakes({ ...job, id: "../x", titel: "?", tasks: [{ ...b, video: { youtube: "x", clip: [2, 1] } }] });
  assert.equal(found.length, 3, found.join("\n"));
  const has = (change: object, what: RegExp) => assert.match(mistakes({ ...job, ...change }).join("\n"), what);
  has({ tasks: [a, a] }, /two tasks/);
  has({ tasks: [{ ...a, options: { pick: [{ value: "own", label: "x" }] } }] }, /two options/);
  has({ tasks: [{ ...a, options: { pikc: [{ value: "x", label: "x" }] } }] }, /not a question/);
  for (const file of ["../x.jpg", "/x.jpg", "a//b", ".env", "a\\b"])
    has({ tasks: [{ ...a, media: [{ type: "image", file }] }] }, /media\[0\].file/);
  has({ fields: [{ key: "k", ask: "?", type: "choice" }], tasks: [{ id: "a" }] }, /no options/);
  for (const disabled of [true, " "]) has({ tasks: [{ ...a, disabled }] }, /disabled must say why/);
  assert.deepEqual(mistakes({ ...job, tasks: [{ ...a, disabled: "It is silent" }] }), []);
});
