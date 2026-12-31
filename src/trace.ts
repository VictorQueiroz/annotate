// Reads what an agent did, from the files that agents and tracing tools write, as a list of steps that a person can judge.
// Which format a file has is seen from its content. The idea is from Annotrace, see PAPERS.md.
import { createHash } from "node:crypto";
import type { Task } from "./jobs.ts";

export type Kind = "reply" | "tool" | "message";
export const KINDS: Kind[] = ["reply", "tool", "message"];
export interface Step {
  /** "reply": what a model wrote. "tool": a call with its result. "message": what one agent said to the others. */
  kind: Kind;
  /** The agents it happened in, from the outside to the inside, and the tool. */
  path: string[];
  asked: string;
  thought: string;
  /** What the tool was given. */
  call?: string;
  words: string;
}
export interface Run {
  id: string;
  asked: string;
  steps: Step[];
}
export interface Traces {
  runs: Run[];
  /** How many spans hold neither a model's words nor a tool. They are no steps. */
  passed: number;
}
export interface TraceFile {
  name: string;
  /** The content, or its lines for a file that may be large. */
  text: string | (() => AsyncIterable<string>);
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const objs = (v: unknown) => list(v).filter(isObj);
const str = (v: unknown) => (typeof v === "string" ? v : "");
/** Exports often hold JSON as a text inside of JSON. */
function open(v: unknown): unknown {
  if (typeof v !== "string" || !/^\s*[[{]/.test(v)) return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}
/** Any value as a text for a person. */
function plain(raw: unknown): string {
  const v = open(raw);
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (isObj(v)) {
    const all = Object.entries(v);
    if (all.length === 1 && typeof all[0][1] === "string") return all[0][1];
    // Code in an argument is only readable with its lines.
    return all
      .map(([key, x]) => {
        const text = typeof x === "string" ? x : JSON.stringify(x, null, 2);
        return `${key}:${text.includes("\n") ? "\n" : " "}${text}`;
      })
      .join("\n");
  }
  return JSON.stringify(v, null, 2);
}

interface Message {
  role: string;
  parts: ({ text: string } | { thought: string } | { call: string; id: string; given: string } | Result)[];
}
interface Result {
  result: string;
  id: string;
}
const ROLES: Record<string, string> = { human: "user", ai: "assistant", model: "assistant", function: "tool" };
/** One part of a message, in the words of OpenAI, Anthropic or OpenTelemetry. */
function part(p: unknown): Message["parts"] {
  if (typeof p === "string") return [{ text: p }];
  if (!isObj(p)) return [];
  const id = str(p.id ?? p.call_id);
  switch (p.type) {
    case "text":
    case "input_text":
    case "output_text":
    case "refusal":
      return [{ text: str(p.text ?? p.content ?? p.refusal) }];
    case "thinking":
    case "reasoning":
      return [{ thought: str(p.thinking ?? p.content ?? p.text) }];
    case "tool_use":
    case "server_tool_use":
    case "tool_call":
      return [{ call: str(p.name), id, given: plain(p.input ?? p.arguments ?? p.args) }];
    case "tool_result":
    case "tool_call_response":
      return [{ result: words(p.content ?? p.response ?? p.result), id: str(p.tool_use_id) || id }];
  }
  return p.type ? [{ text: `[${String(p.type)}]` }] : [{ text: plain(p) }];
}
/** The text of a message's content, or of a tool's result. */
const words = (v: unknown): string =>
  Array.isArray(v) && v.every((p) => isObj(p) && typeof p.type === "string")
    ? v.flatMap((p) => part(p).map((x) => ("text" in x ? x.text : ""))).join("\n")
    : plain(v);
function message(raw: Obj): Message | undefined {
  // LangChain wraps its messages, in two ways.
  const inner = isObj(raw.kwargs) ? raw.kwargs : isObj(raw.data) ? raw.data : raw,
    named =
      str(raw.role ?? raw.type ?? inner.type) || (/(\w+)Message/.exec(String(list(raw.id).at(-1))) ?? [])[1] || "",
    role = ROLES[named.toLowerCase()] ?? named.toLowerCase();
  if (!["user", "assistant", "tool", "system", "developer"].includes(role)) return;
  const content = inner.content ?? inner.parts,
    thought = inner.reasoning_content ?? inner.reasoning;
  if (role === "tool" && !objs(content).some((p) => p.type === "tool_call_response"))
    return { role, parts: [{ result: words(content), id: str(inner.tool_call_id) }] };
  const parts: Message["parts"] = [
    ...(typeof thought === "string" ? [{ thought }] : []),
    ...(Array.isArray(content) ? content.flatMap(part) : [{ text: plain(content) }]),
  ];
  const known = new Set(parts.map((p) => ("call" in p ? p.id : "")));
  for (const c of objs(inner.tool_calls ?? (inner.function_call ? [inner.function_call] : []))) {
    const f = isObj(c.function) ? c.function : c;
    // LangChain repeats a call in the content.
    if (!c.id || !known.has(str(c.id)))
      parts.push({ call: str(f.name), id: str(c.id), given: plain(f.arguments ?? f.args) });
  }
  return { role, parts };
}
/** The messages in what a model was given or gave back, wherever its library puts them. */
function messages(raw: unknown): Message[] | undefined {
  const v = open(raw);
  if (Array.isArray(v)) {
    const all = v.flat(2).map((m) => (isObj(m) ? message(m) : undefined));
    return all.length && all.every((m) => m) ? (all as Message[]) : undefined;
  }
  if (!isObj(v)) return;
  if (v.role || v.kwargs) {
    const one = message(v);
    if (one) return [one];
  }
  if (v.choices || v.generations)
    return messages(
      list(v.choices ?? v.generations)
        .flat(2)
        .map((c) => (isObj(c) ? (c.message ?? { role: "assistant", content: c.text }) : c)),
    );
  for (const key of ["messages", "message", "input", "output"]) {
    const found = v[key] === undefined || typeof v[key] === "string" ? undefined : messages(v[key]);
    if (found) return found;
  }
}
const said = (m: Message) =>
  m.parts
    .flatMap((p) => ("text" in p ? [p.text] : []))
    .join("\n")
    .trim();
/** What was asked last. Without messages, it is the whole input. */
function question(input: unknown): string {
  const all = messages(input);
  return all ? said(all.findLast((m) => m.role === "user" && said(m)) ?? { role: "", parts: [] }) : plain(input);
}

/** Puts steps together from messages, in their order. */
class Steps {
  readonly all: Step[] = [];
  #thought: string[] = [];
  #calls = new Map<string, Step>();
  /** The latest question, for the steps after it. */
  asked = "";
  /** The first question that somebody typed. */
  first = "";
  add(step: Pick<Step, "kind" | "path" | "words"> & Partial<Step>) {
    const whole = { asked: this.asked, thought: this.#thought.join("\n\n"), ...step };
    this.#thought = [];
    this.all.push(whole);
    return whole;
  }
  think(text: string) {
    if (text.trim()) this.#thought.push(text.trim());
  }
  /** Some models write their whole work into one text, with tags. Each of its cycles is a step. */
  reply(text: string, path: string[]) {
    const tags = /<(think|thinking|search|information|answer)>([\s\S]*?)<\/\1>/g;
    let end = 0,
      last: Step | undefined;
    const between = (piece: string) => {
      if (piece.trim()) this.add({ kind: "reply", path, words: piece.trim() });
    };
    for (const m of text.matchAll(tags)) {
      between(text.slice(end, m.index));
      end = m.index + m[0].length;
      const inside = m[2].trim();
      if (m[1].startsWith("think")) this.think(inside);
      else if (m[1] === "search") last = this.add({ kind: "tool", path: [...path, "search"], call: inside, words: "" });
      else if (m[1] === "information" && last) last.words = inside;
      else between(inside);
    }
    between(text.slice(end));
  }
  message(m: Message, path: string[] = [], calls = (_: string, __: string) => true) {
    if (m.role === "system" || m.role === "developer") return;
    for (const p of m.parts) {
      if ("thought" in p) this.think(p.thought);
      else if ("text" in p) {
        if (m.role === "assistant") this.reply(p.text, path);
      } else if ("call" in p) {
        if (!calls(p.call, p.id)) continue;
        const step = this.add({ kind: "tool", path: [...path, p.call || "tool"], call: p.given, words: "" });
        if (p.id) this.#calls.set(p.id, step);
      } else {
        const step = this.#calls.get(p.id);
        if (step) step.words = p.result;
        else this.add({ kind: "tool", path: [...path, "tool"], words: p.result });
      }
    }
    // What a program put into the person's turn is not what they asked.
    const text =
      m.role === "user"
        ? said(m)
            .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
            .trim()
        : "";
    if (!text || /^(# AGENTS\.md|<environment_context>)/.test(text)) return;
    // A whole text in a tag comes from a program, such as another agent. It only counts while nobody asked anything.
    if (!/^<([\w-]+)[^>]*>[\s\S]*<\/[\w-]+>$/.test(text)) this.first ||= text;
    else if (this.first) return;
    this.asked = text;
  }
}

interface Span {
  id: string;
  parent: string;
  trace: string;
  name: string;
  kind: "agent" | "model" | "tool" | "other";
  start: string;
  input: unknown;
  output: unknown;
  call?: string;
  error: string;
}
/** Steps from spans that contain each other. A span with steps inside is no step itself, so nothing is judged twice. */
function fromSpans(all: Span[]): Traces {
  const traces = new Map<string, Span[]>(),
    runs: Run[] = [];
  let passed = 0;
  const put = <T>(map: Map<string, T[]>, key: string, v: T) => {
    const there = map.get(key);
    if (there) there.push(v);
    else map.set(key, [v]);
  };
  for (const s of all) put(traces, s.trace, s);
  for (const [trace, found] of traces) {
    // The same span can be in two files.
    const spans = [...new Map(found.map((s) => [s.id, s])).values()],
      ids = new Set(spans.map((s) => s.id)),
      under = new Map<string, Span[]>(),
      tools = spans.filter((s) => s.kind === "tool"),
      names = new Set(tools.map((s) => s.name)),
      calls = new Set(tools.map((s) => s.call).filter((c) => c));
    spans.sort((a, b) => (a.start < b.start ? -1 : +(a.start > b.start)));
    for (const s of spans) {
      put(under, ids.has(s.parent) && s.parent !== s.id ? s.parent : "", s);
    }
    const holds = (s: Span): boolean =>
      (under.get(s.id) ?? []).some((c) => c.kind === "model" || c.kind === "tool" || holds(c));
    const steps = new Steps(),
      walk = (s: Span, path: string[]) => {
        const inside = under.get(s.id) ?? [],
          before = steps.asked,
          failed = s.error && `Error: ${s.error}`,
          whole = (text: string) => [text, failed].filter((x) => x).join("\n");
        if (s.kind === "model") {
          const given = question(s.input);
          if (!steps.asked) steps.asked = given;
          const out = messages(s.output);
          // A call that has a span of its own is a step there, with its result.
          if (out)
            for (const m of out)
              steps.message(m, path, (name, id) => !(id ? calls.has(id) : false) && !names.has(name));
          else if (plain(s.output)) steps.reply(plain(s.output), path);
          if (failed) steps.add({ kind: "reply", path, words: failed });
        } else if (s.kind === "tool" && !holds(s)) {
          steps.add({
            kind: "tool",
            path: [...path, s.name],
            call: plain(s.input),
            words: whole(words(s.output)),
          });
          return;
        } else if (s.kind === "agent" && !holds(s)) {
          const asked = question(s.input) || before,
            out = messages(s.output);
          {
            steps.add({
              kind: "reply",
              path: [...path, s.name],
              asked,
              words: whole(out ? out.map(said).join("\n") : plain(s.output)),
            });
            return;
          }
        } else {
          if (s.kind === "other" && !holds(s)) passed++;
          const asked = s.kind === "other" && before ? "" : question(s.input);
          if (asked) steps.asked = asked;
        }
        const named = s.kind === "agent" || s.kind === "tool" ? [...path, s.name] : path;
        for (const c of inside) walk(c, named);
        // The question of an agent inside ends with that agent.
        if (before && named !== path) steps.asked = before;
      };
    let asked = "";
    for (const s of under.get("") ?? []) {
      walk(s, []);
      asked ||= question(s.input);
    }
    runs.push({ id: trace, asked: asked || (steps.all[0]?.asked ?? ""), steps: steps.all });
  }
  return { runs, passed };
}

/** The value of an attribute in OTLP's JSON, which says the type of each. */
function attribute(v: unknown): unknown {
  if (!isObj(v)) return v;
  if (isObj(v.arrayValue)) return list(v.arrayValue.values).map(attribute);
  if (isObj(v.kvlistValue))
    return Object.fromEntries(objs(v.kvlistValue.values).map((x) => [String(x.key), attribute(x.value)]));
  return Object.values(v)[0];
}
const OPERATIONS: Record<string, Span["kind"]> = {
  invoke_agent: "agent",
  create_agent: "other",
  execute_tool: "tool",
  chat: "model",
  text_completion: "model",
  generate_content: "model",
};
function openTelemetry(record: Obj): Span[] {
  return objs(record.resourceSpans)
    .flatMap((r) => objs(r.scopeSpans))
    .flatMap((s) => objs(s.spans))
    .map((s) => {
      const a: Obj = Object.fromEntries(objs(s.attributes).map((x) => [String(x.key), attribute(x.value)])),
        kind = OPERATIONS[str(a["gen_ai.operation.name"])] ?? "other",
        status = isObj(s.status) ? s.status : {};
      return {
        id: str(s.spanId),
        parent: str(s.parentSpanId),
        trace: str(s.traceId),
        kind,
        name: str((kind === "agent" && a["gen_ai.agent.name"]) || (kind === "tool" && a["gen_ai.tool.name"]) || s.name),
        // Nanoseconds do not fit into a number.
        start: String(s.startTimeUnixNano ?? "").padStart(20, "0"),
        input: kind === "tool" ? a["gen_ai.tool.call.arguments"] : a["gen_ai.input.messages"],
        output: kind === "tool" ? a["gen_ai.tool.call.result"] : a["gen_ai.output.messages"],
        call: str(a["gen_ai.tool.call.id"]),
        error: status.code === 2 || status.code === "STATUS_CODE_ERROR" ? str(status.message) || "it failed" : "",
      };
    });
}
const RUN_TYPES: Record<string, Span["kind"]> = { llm: "model", tool: "tool", retriever: "tool" };
const langSmith = (r: Obj): Span[] => [
  {
    id: str(r.id),
    parent: str(r.parent_run_id),
    trace: str(r.trace_id) || str(r.id),
    kind: RUN_TYPES[str(r.run_type)] ?? "other",
    name: str(r.name),
    start: str(r.start_time),
    input: r.inputs,
    output: r.outputs,
    error: str(r.error),
  },
  ...objs(r.child_runs).flatMap((c) =>
    langSmith({ ...c, trace_id: r.trace_id ?? r.id, parent_run_id: c.parent_run_id ?? r.id }),
  ),
];
const OBSERVED: Record<string, Span["kind"]> = {
  GENERATION: "model",
  TOOL: "tool",
  RETRIEVER: "tool",
  AGENT: "agent",
  SPAN: "other",
  EVENT: "other",
  CHAIN: "other",
  EVALUATOR: "other",
  EMBEDDING: "other",
  GUARDRAIL: "other",
};
const observation = (o: Obj, trace = ""): Span => ({
  id: str(o.id),
  parent: str(o.parentObservationId ?? o.parent_observation_id) || trace,
  trace: str(o.traceId ?? o.trace_id) || trace,
  kind: OBSERVED[str(o.type)] ?? "other",
  name: str(o.name),
  start: str(o.startTime ?? o.start_time),
  input: o.input,
  output: o.output,
  error: o.level === "ERROR" ? str(o.statusMessage ?? o.status_message) || "it failed" : "",
});
const langfuse = (r: Obj): Span[] =>
  Array.isArray(r.observations)
    ? [
        { ...observation(r), id: str(r.id), trace: str(r.id), kind: "other", start: "" },
        ...objs(r.observations).map((o) => observation(o, str(r.id))),
      ]
    : [observation(r)];

function chat(all: Message[], id: string): Run {
  const steps = new Steps();
  for (const m of all) steps.message(m);
  return { id, asked: steps.first || steps.asked, steps: steps.all };
}
function whoAndWhen(r: Obj, name: string): Run {
  const asked = str(r.question),
    steps = objs(r.history).flatMap((m): Step[] => {
      const who = str(m.name) || str(m.role);
      return ["human", "system"].includes(who)
        ? []
        : [{ kind: "message", path: [who], asked, thought: "", words: plain(m.content) }];
    });
  // It also holds the answer and the step that somebody blamed. Whoever judges the steps must not see them.
  return { id: str(r.question_ID) || name, asked, steps };
}
function claudeCode(records: Obj[], id: string): Run {
  const once = new Map(records.map((r, n) => [str(r.uuid) || String(n), r])),
    all: Message[] = [];
  for (const r of once.values())
    if ((r.type === "user" || r.type === "assistant") && !r.isMeta && !r.isCompactSummary && isObj(r.message)) {
      const m = message(r.message);
      if (m) all.push(m);
    }
  return chat(all, id);
}
function codex(records: Obj[], name: string): Run {
  const all: Message[] = [];
  let id = name;
  for (const { type, payload: p } of records) {
    if (!isObj(p)) continue;
    if (type === "session_meta") id = str(p.id) || id;
    if (type !== "response_item") continue;
    const kind = str(p.type),
      call = str(p.call_id) || str(p.id);
    if (kind === "message") {
      const m = message(p);
      if (m) all.push(m);
    } else if (kind === "reasoning")
      all.push({
        role: "assistant",
        parts: [...objs(p.summary), ...objs(p.content)].map((s) => ({ thought: str(s.text) })),
      });
    else if (kind.endsWith("_output")) all.push({ role: "tool", parts: [{ result: words(open(p.output)), id: call }] });
    else if (kind.endsWith("_call"))
      all.push({
        role: "assistant",
        parts: [
          {
            call: str(p.name) || kind.replace(/_call$/, ""),
            id: call,
            given: plain(p.arguments ?? p.input ?? p.action),
          },
        ],
      });
  }
  return chat(all, id);
}

/** Without the pictures, which can be most of a trace. */
const light = (content: unknown): unknown =>
  Array.isArray(content)
    ? content.map((p: unknown) => {
        if (!isObj(p)) return p;
        if (/image|document|file/.test(str(p.type))) return { type: p.type };
        return Array.isArray(p.content) ? { ...p, content: light(p.content) } : p;
      })
    : content;
/** What is needed of a line that an agent wrote. The files can be larger than the memory. */
function needed(r: Obj): Obj | undefined {
  if (isObj(r.payload)) {
    const { encrypted_content: _, ...p } = r.payload;
    if (r.type === "session_meta") return { type: r.type, payload: { id: p.id } };
    if (r.type !== "response_item") return;
    return { type: r.type, payload: { ...p, content: light(p.content), output: light(p.output) } };
  }
  // Langfuse knows sessions too.
  if (!r.sessionId || typeof r.type !== "string" || OBSERVED[r.type]) return r;
  if ((r.type !== "user" && r.type !== "assistant") || !isObj(r.message)) return;
  const { type, uuid, sessionId, isMeta, isCompactSummary, message: m } = r;
  return { type, uuid, sessionId, isMeta, isCompactSummary, message: { role: m.role, content: light(m.content) } };
}
/** The records of a file with JSON, or with one JSON in each line. */
async function records({ name, text }: TraceFile): Promise<Obj[]> {
  const all: Obj[] = [],
    pieces: string[] = [];
  let broken = false,
    first = true;
  for await (const l of typeof text === "string" ? text.split("\n") : text()) {
    if (pieces.length) pieces.push(l);
    else if (l.trim()) {
      // An agent that is still at work may be writing the last line right now.
      if (broken) throw new Error(`${name} is not JSON`);
      try {
        for (const r of unwrapped(JSON.parse(l))) {
          const kept = needed(r);
          if (kept) all.push(kept);
        }
      } catch {
        if (first) pieces.push(l);
        else broken = true;
      }
      first = false;
    }
  }
  if (!pieces.length) return all;
  try {
    return unwrapped(JSON.parse(pieces.join("\n")));
  } catch {
    throw new Error(`${name} is not JSON`);
  }
}
/** The records in a list, or in what an interface answered. */
function unwrapped(v: unknown): Obj[] {
  for (const key of ["runs", "data", "traces"]) if (isObj(v) && Array.isArray(v[key])) return objs(v[key]);
  return objs(Array.isArray(v) ? v : [v]);
}

/** Reads all files together, because one run can be spread over several. `unknown` gets the files that are no traces. */
export async function readTraces(files: TraceFile[], unknown: (name: string) => void): Promise<Traces> {
  const runs: Run[] = [],
    spans: Span[] = [],
    // One call with many thousand arguments would fail.
    keep = (more: Span[]) => {
      for (const s of more) spans.push(s);
    };
  for (const f of files) {
    const all = await records(f),
      name = f.name.replace(/^.*[\\/]/, "").replace(/\.\w+$/, ""),
      some = (is: (r: Obj) => unknown) => all.some(is);
    if (some((r) => r.resourceSpans)) keep(all.flatMap(openTelemetry));
    else if (some((r) => r.run_type)) keep(all.filter((r) => r.run_type).flatMap(langSmith));
    else if (some((r) => Array.isArray(r.observations) || (OBSERVED[str(r.type)] && (r.traceId ?? r.trace_id))))
      keep(all.flatMap(langfuse));
    else if (some((r) => r.type === "response_item" || r.type === "session_meta")) runs.push(codex(all, name));
    else if (some((r) => isObj(r.message) && (r.sessionId || r.uuid))) runs.push(claudeCode(all, name));
    else if (some((r) => Array.isArray(r.history))) for (const r of all) runs.push(whoAndWhen(r, name));
    else if (some((r) => Array.isArray(r.messages)))
      all.forEach((r, n) => {
        const found = messages(r.messages);
        if (found) runs.push(chat(found, str(r.id) || (all.length > 1 ? `${name}-${n + 1}` : name)));
      });
    else {
      const found = messages(all);
      if (found) runs.push(chat(found, name));
      else unknown(f.name);
    }
  }
  const nested = fromSpans(spans),
    short = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 6),
    out = new Map<string, Run>();
  for (const r of [...runs, ...nested.runs]) {
    if (!r.steps.length) continue;
    // The id becomes the name of a folder. If that changes it, a hash keeps it apart from others.
    let id = r.id
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64);
    if (!id || id !== r.id.toLowerCase()) id = `${id || "run"}-${short(r.id)}`;
    const twin = out.get(id);
    if (twin && short(twin.steps) === short(r.steps)) continue;
    out.set(twin ? `${id}-${short(r.steps)}` : id, r);
  }
  return { runs: [...out].map(([id, r]) => ({ ...r, id })), passed: nested.passed };
}

/** Shortens a text in its middle, and says so. */
export function clip(text: string, most: number): string {
  // The colours of a terminal are noise here.
  const t = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim(),
    all = [...t];
  if (all.length <= most) return t;
  const head = Math.ceil((most * 2) / 3),
    left = all.length - most;
  return `${all.slice(0, head).join("")}\n[… ${left} characters left out …]\n${all.slice(head - most).join("")}`;
}
/** The first line, for a list. */
export const line = (text: string, most = 80) => {
  const first = text.trim().split("\n")[0].trim();
  return first.length > most ? `${first.slice(0, most - 1).trimEnd()}…` : first;
};
/** What a person sees of a step: the question, the step before, and then the step itself. */
export function taskOf(run: Run, n: number): Task {
  const s = run.steps[n],
    before = run.steps[n - 1],
    text: NonNullable<Task["text"]> = [],
    show = (who: string, words: string, most: number) => {
      const t = clip(words, most);
      if (t) text.push({ who, words: t });
    };
  show("Asked", s.asked, 1500);
  if (before)
    show(
      `Before (${before.path.join(" › ") || before.kind})`,
      [before.call, before.words].filter((x) => x).join("\n→ "),
      600,
    );
  show("Thought", s.thought, 2000);
  if (s.kind === "tool") {
    show("Call", s.call ?? "", 4000);
    show("Result", s.words.trim() || "(nothing)", 4000);
  } else show(s.kind === "reply" ? "Reply" : "Message", s.words, 8000);
  return {
    // Counted among all steps of the run, so a choice of steps does not change it.
    id: `${run.id}/${String(n + 1).padStart(5, "0")}`,
    category: run.id,
    title: `Step ${n + 1} · ${[...s.path, ...(s.kind === "reply" ? ["reply"] : [])].join(" › ")}`,
    text,
  };
}
