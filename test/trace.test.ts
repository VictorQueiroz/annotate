import { required } from "../src/required.ts";
// All traces here are invented. The formats are those that the tools document, or that they were seen to write.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { suite } from "./suite.ts";
import { agreed } from "../src/agreement.ts";
import { Backend } from "../src/backend.ts";
import { clip, readTraces, taskOf } from "../src/trace.ts";

const json = JSON.stringify,
  lines = (...all: unknown[]) => all.map((x) => json(x)).join("\n"),
  read = (text: string, name = "a/run.json") => readTraces([{ name, text }], (n) => assert.fail(`${n} is unknown`)),
  /** The steps in short: the kind, the path, what a tool got, and the words. */
  short = async (text: string, name?: string) => {
    const { runs } = await read(text, name);
    assert.equal(runs.length, 1);
    return runs[0].steps.map((s) => [s.kind, s.path.join("/"), s.call ?? "", s.words]);
  };

const { test, finish } = suite();
test("OpenTelemetry: spans with steps inside are no steps, and a call is not judged twice", async () => {
  const value = (v: unknown) => ({ stringValue: typeof v === "string" ? v : json(v) }),
    span = (id: string, parent: string, start: number, attributes: Record<string, unknown>, more = {}) => ({
      traceId: "aa11",
      spanId: id,
      parentSpanId: parent,
      name: id,
      startTimeUnixNano: String(start),
      attributes: Object.entries(attributes).map(([key, v]) => ({ key: `gen_ai.${key}`, value: value(v) })),
      ...more,
    }),
    user = [{ role: "user", parts: [{ type: "text", content: "Weather in Paris?" }] }],
    spans = [
      // Written when they end, so the outer one comes last.
      span("t1", "root", 30, {
        "operation.name": "execute_tool",
        "tool.name": "get_weather",
        "tool.call.id": "c1",
        "tool.call.arguments": { city: "Paris", days: 1 },
        "tool.call.result": "rainy, 57°F",
      }),
      span("m1", "root", 20, {
        "operation.name": "chat",
        "input.messages": user,
        "output.messages": [
          {
            role: "assistant",
            parts: [
              { type: "reasoning", content: "I need the weather." },
              { type: "tool_call", id: "c1", name: "get_weather", arguments: { city: "Paris" } },
            ],
          },
        ],
      }),
      span("m2", "root", 100, {
        "operation.name": "chat",
        "input.messages": user,
        "output.messages": [{ role: "assistant", parts: [{ type: "text", content: "It rains." }] }],
      }),
      span("http", "root", 25, {}),
      span("root", "", 9, { "operation.name": "invoke_agent", "agent.name": "Guide", "input.messages": user }),
    ],
    text = json({ resourceSpans: [{ scopeSpans: [{ spans }] }] });
  assert.deepEqual(await short(text), [
    ["tool", "Guide/get_weather", "city: Paris\ndays: 1", "rainy, 57°F"],
    ["reply", "Guide", "", "It rains."],
  ]);
  const { runs, passed } = await read(text);
  assert.equal(passed, 1);
  assert.equal(runs[0].id, "aa11");
  assert.equal(runs[0].asked, "Weather in Paris?");
  assert.equal(runs[0].steps[0].thought, "I need the weather.");
  assert.equal(runs[0].steps[1].thought, "");
});

test("LangSmith: the order comes from the start, and an error is shown", async () => {
  const run = (id: string, parent: string | null, run_type: string, start: string, more: object) => ({
    id,
    trace_id: "r",
    parent_run_id: parent,
    run_type,
    name: id,
    start_time: `2026-01-01T00:00:0${start}`,
    dotted_order: `${start}Z${id}`,
    ...more,
  });
  const text = lines(
    run("search", "r", "retriever", "2", { inputs: { query: "moon" }, outputs: null, error: "timed out" }),
    run("r", null, "chain", "0", { inputs: { question: "How far is the moon?" } }),
    run("model", "r", "llm", "3", {
      inputs: { messages: [{ role: "user", content: "How far is the moon?" }] },
      outputs: { generations: [[{ message: { id: ["langchain", "AIMessage"], kwargs: { content: "Far." } } }]] },
    }),
  );
  assert.deepEqual(await short(text, "runs.jsonl"), [
    ["tool", "search", "moon", "Error: timed out"],
    ["reply", "", "", "Far."],
  ]);
  assert.equal((await read(text)).runs[0].asked, "How far is the moon?");
});

test("Langfuse: a trace with its observations, and rows of observations", async () => {
  const observations = [
      { id: "g", type: "GENERATION", parentObservationId: "a", startTime: "2", input: "Hi", output: "Hello" },
      { id: "a", type: "AGENT", name: "helper", parentObservationId: null, startTime: "1", input: "Hi" },
      { id: "s", type: "SPAN", name: "wait", parentObservationId: "a", startTime: "3" },
    ],
    trace = json({ id: "T1", name: "chat", input: "Hi", observations });
  assert.deepEqual(await short(trace), [["reply", "helper", "", "Hello"]]);
  assert.equal((await read(trace)).passed, 1);
  const rows = observations.map(({ parentObservationId, startTime, ...o }) => ({
    ...o,
    trace_id: "T1",
    parent_observation_id: parentObservationId,
    start_time: startTime,
  }));
  assert.deepEqual(await short(lines(...rows)), [["reply", "helper", "", "Hello"]]);
});

test("messages of OpenAI and Anthropic become the same steps", async () => {
  const openai = {
      messages: [
        { role: "system", content: "Be kind." },
        { role: "user", content: "Add 2 and 2" },
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "1", type: "function", function: { name: "add", arguments: '{"sum":"2+2"}' } }],
        },
        { role: "tool", tool_call_id: "1", content: "4" },
        { role: "assistant", content: "It is 4." },
      ],
    },
    anthropic = [
      { role: "user", content: "Add 2 and 2" },
      { role: "assistant", content: [{ type: "tool_use", id: "1", name: "add", input: { sum: "2+2" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: [{ type: "text", text: "4" }] }] },
      { role: "assistant", content: [{ type: "text", text: "It is 4." }] },
    ],
    steps = [
      ["tool", "add", "2+2", "4"],
      ["reply", "", "", "It is 4."],
    ];
  assert.deepEqual(await short(json(openai)), steps);
  assert.deepEqual(await short(json(anthropic)), steps);
  assert.deepEqual(
    (await read(lines(openai, openai), "two.jsonl")).runs.map((r) => r.id),
    ["two-1", "two-2"],
  );
});

test("a reply with tags is split into its cycles", async () => {
  const content =
    "<think>Look it up</think><search>moon</search><information>384,400 km</information><think>Done</think><answer>Far</answer>";
  const text = json([
    { role: "user", content: "How far?" },
    { role: "assistant", content },
  ]);
  assert.deepEqual(await short(text), [
    ["tool", "search", "moon", "384,400 km"],
    ["reply", "", "", "Far"],
  ]);
  assert.deepEqual(
    (await read(text)).runs[0].steps.map((s) => s.thought),
    ["Look it up", "Done"],
  );
});

test("Who&When: the answer and the blamed step stay out of the tasks", async () => {
  const text = json({
    question: "Which one?",
    question_ID: "q-1",
    ground_truth: "SECRET",
    mistake_agent: "Coder",
    mistake_step: "1",
    mistake_reason: "SECRET",
    history: [
      { role: "human", content: "Which one?" },
      { role: "assistant", name: "Coder", content: "print(1)" },
      { role: "Orchestrator (thought)", content: "Good" },
    ],
  });
  assert.deepEqual(await short(text), [
    ["message", "Coder", "", "print(1)"],
    ["message", "Orchestrator (thought)", "", "Good"],
  ]);
  const { runs } = await read(text);
  assert.doesNotMatch(json(runs[0].steps.map((_, n) => taskOf(runs[0], n))), /SECRET/);
});

test("Claude Code: what the program adds is no question, and a repeated line counts once", async () => {
  const line = (uuid: string, type: string, content: unknown, more = {}) => ({
      type,
      uuid,
      sessionId: "s",
      message: { role: type, content },
      ...more,
    }),
    call = line("2", "assistant", [
      { type: "thinking", thinking: "Look first" },
      { type: "tool_use", id: "t", name: "Bash", input: { command: "ls" } },
    ]);
  const text = `${lines(
    { type: "queue-operation", sessionId: "s" },
    line("0", "user", "Not mine", { isMeta: true }),
    line("1", "user", "List the files"),
    call,
    call,
    line("3", "user", [
      { type: "tool_result", tool_use_id: "t", content: "a.txt" },
      { type: "text", text: "<system-reminder>Be quick</system-reminder>" },
    ]),
    line("4", "assistant", [{ type: "text", text: "One file." }]),
  )}\n{"type":"assis`;
  assert.deepEqual(await short(text, "s.jsonl"), [
    ["tool", "Bash", "ls", "a.txt"],
    ["reply", "", "", "One file."],
  ]);
  assert.ok((await read(text)).runs[0].steps.every((s) => s.asked === "List the files"));
});

test("Codex: calls and their results belong together", async () => {
  const item = (payload: object) => ({ type: "response_item", payload }),
    say = (role: string, text: string) =>
      item({ type: "message", role, content: [{ type: role === "assistant" ? "output_text" : "input_text", text }] });
  const text = lines(
    { type: "session_meta", payload: { id: "ab-1" } },
    say("developer", "Rules"),
    say("user", "<environment_context>\nx\n</environment_context>"),
    say("user", "Fix it"),
    item({ type: "reasoning", summary: [{ type: "summary_text", text: "Plan" }], encrypted_content: "zzz" }),
    item({ type: "custom_tool_call", call_id: "1", name: "exec", input: "make" }),
    item({ type: "custom_tool_call_output", call_id: "1", output: [{ type: "input_text", text: "ok" }] }),
    { type: "event_msg", payload: { type: "agent_message", message: "Fixed" } },
    say("assistant", "Fixed"),
  );
  assert.deepEqual(await short(text, "x.jsonl"), [
    ["tool", "exec", "make", "ok"],
    ["reply", "", "", "Fixed"],
  ]);
  const [run] = (await read(text)).runs;
  assert.deepEqual([run.id, run.asked, run.steps[0].thought], ["ab-1", "Fix it", "Plan"]);
});

test("a session that another agent started has that agent's words as its question", async () => {
  const say = (role: string, content: string) => ({
    type: role,
    uuid: content,
    sessionId: "s",
    message: { role, content },
  });
  const [run] = (await read(lines(say("user", "<task>Count</task>"), say("assistant", "3")))).runs;
  assert.equal(run.asked, "<task>Count</task>");
  const talk = lines(
    say("user", "<hint>x</hint>"),
    say("user", "Real"),
    say("user", "<note>y</note>"),
    say("assistant", "Yes"),
  );
  assert.equal((await read(talk)).runs[0].steps[0].asked, "Real");
});

test("other files are named, and broken ones are refused", async () => {
  const unknown: string[] = [];
  assert.equal(
    (await readTraces([{ name: "package.json", text: '{"name":"x"}' }], (n) => unknown.push(n))).runs.length,
    0,
  );
  assert.deepEqual(unknown, ["package.json"]);
  await assert.rejects(read("not json"), /is not JSON/);
});

test("long texts are cut in the middle, and say so", async () => {
  const cut = clip(`${"a".repeat(80)}${"b".repeat(80)}`, 90);
  assert.match(cut, /^a{60}\n\[… 70 characters left out …\]\nb{30}$/);
  assert.equal(clip("\x1b[31mred\x1b[0m", 90), "red");
});

test("κ is what the textbook says", async () => {
  // Cohen's own kind of table: 20 yes/yes, 5 yes/no, 10 no/yes, 15 no/no gives 0.7 and κ 0.4.
  const pairs = (n: number, a: string, b: string) => Array.from({ length: n }, (): [string, string] => [a, b]);
  const r = required(
    agreed([...pairs(20, "y", "y"), ...pairs(5, "y", "n"), ...pairs(10, "n", "y"), ...pairs(15, "n", "n")]),
  );
  assert.equal(r.tasks, 50);
  assert.equal(r.same, 35);
  assert.ok(Math.abs(required(r.kappa).share - 0.4) < 1e-9);
  assert.ok(required(r.kappa).low < 0.4 && required(r.kappa).high > 0.4);
  // Wilson's margin for 35 of 50, from its formula.
  assert.ok(Math.abs(r.share.low - 0.5625) < 0.001 && Math.abs(r.share.high - 0.809) < 0.001, json(r.share));
  assert.equal(required(agreed(pairs(9, "y", "y"))).kappa, null);
  assert.equal(required(required(agreed(pairs(9, "y", "n"))).kappa).share, 0);
  assert.equal(agreed([]), null);
});

const top = mkdtempSync(join(tmpdir(), "annotate-trace-"));
mkdirSync(join(top, "annotations"));
after(() => rmSync(top, { recursive: true }));
async function as<T>(annotator: string, work: (b: Backend) => Promise<T>) {
  const b = await Backend.open({ folder: join(top, "annotations"), home: join(top, "home"), annotator });
  try {
    await b.refresh();
    return await work(b);
  } finally {
    b.store.close();
  }
}
const talk = (id: string, replies: number) =>
  json({
    id,
    messages: Array.from({ length: replies }, (_, n) => [
      { role: "user", content: `Question ${n}` },
      { role: "assistant", content: `Reply ${n} of ${id}` },
    ]).flat(),
  });

test("importing again keeps the annotations, and people are compared", async () => {
  await as("a1", async (b) => {
    const first = await b.import("runs", [{ name: "one.json", text: talk("one", 6) }], { title: "Runs" });
    assert.deepEqual([first.runs, first.steps, first.tasks], [1, 6, 6]);
    await b.refresh();
    assert.deepEqual([...b.store.problems()], []);
  });
  const said: Record<string, string[]> = {
    a1: ["right", "right", "right", "wrong", "wrong"],
    a2: ["right", "right", "wrong", "wrong", "wrong"],
  };
  for (const [who, values] of Object.entries(said))
    await as(who, async (b) => {
      for (const [n, step] of values.entries()) {
        const task = `one/0000${n + 1}`,
          { material } = await b.detail("runs", task);
        await b.save({
          save: `${who === "a1" ? "a" : "b"}${n}`.padEnd(16, "0"),
          job: "runs",
          task,
          material: required(material),
          annotation: { values: { step }, written: {}, plays: 0, seconds: 1 },
        });
      }
    });
  await as("a1", async (b) => {
    const off = join(top, "annotations/runs/tasks/one/00006.json");
    writeFileSync(
      off,
      json({ ...(JSON.parse(readFileSync(off, "utf8")) as { disabled?: string }), disabled: "Not needed" }),
    );
    const more = await b.import("runs", [
      { name: "one.json", text: talk("one", 6) },
      { name: "two.json", text: talk("two", 2) },
    ]);
    assert.deepEqual([more.runs, more.tasks], [2, 8]);
    await b.refresh();
    assert.equal((JSON.parse(readFileSync(off, "utf8")) as { disabled?: string }).disabled, "Not needed");
    const r = b.agreement("runs");
    assert.deepEqual(r.annotators, { a1: 5, a2: 5 });
    assert.equal(r.pairs.length, 1);
    const [on] = r.pairs[0].on;
    assert.deepEqual([on.tasks, on.same, on.different], [5, 4, [{ task: "one/00003", a: "right", b: "wrong" }]]);
    // By hand: 0.8 seen, 0.6·0.4 + 0.4·0.6 = 0.48 by chance.
    assert.ok(Math.abs(required(on.kappa).share - 0.32 / 0.52) < 1e-9);
    const job = JSON.parse(
      readFileSync(join(top, "annotations/runs/job.json"), "utf8"),
    ) as import("../src/jobs.ts").Job;
    assert.equal(job.title, "Runs");
    assert.deepEqual(
      required(job.categories).map((c: { id: string }) => c.id),
      ["one", "two"],
    );
    await assert.rejects(
      b.import("runs", [{ name: "x.json", text: talk("x", 1) }], { title: "Other" }),
      /there already/,
    );
  });
});

test("own questions, kinds and a sample that stays the same", async () => {
  await as("a1", async (b) => {
    const files = [{ name: "big.json", text: talk("big", 40) }],
      questions = [{ key: "why", ask: "Why?", type: "text" }];
    await b.import("few", files, { questions, limit: 5, steps: ["reply"] });
    const names = () => readdirSync(join(top, "annotations/few/tasks/big")).sort(),
      before = names();
    assert.equal(before.length, 5);
    await b.import("few", files, { limit: 5 });
    assert.deepEqual(names(), before);
    await assert.rejects(b.import("none", files, { steps: ["tool"] }), /no steps of this kind/);
    await assert.rejects(b.import("bad", files, { questions: [{ key: "x" }] }), /fields/);
    await assert.rejects(b.import("Bad", files), /small letters/);
  });
});

await finish();
