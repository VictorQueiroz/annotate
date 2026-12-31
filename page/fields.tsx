import { useEffectEvent } from "react";
import { required } from "../src/required.ts";
import { cn } from "cn";
import { Loader, Paperclip, Play, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  LONGEST,
  missing,
  optionsOf,
  taken,
  recording,
  type Attached,
  type Field,
  type Region,
  type Said,
  type Section,
  type Task,
} from "../src/jobs";
import { keyOf } from "../src/prints";
import { attach } from "./connection";
import { clock, seconds } from "./engine";
import type { Loaded, Player } from "./media";
import type { Comment } from "./prints";
import { DiffViewer, lines } from "./diff";
import { Recording, type Editing } from "./recording";

export interface Change {
  said: Said;
  /** The question that the person touched. */
  field: Field;
  option?: string;
}
interface Around {
  scene?: (n: number, marks: import("./scene").Marks) => ReactNode;
  job: string;
  task: Task;
  /** The checked recording that a question about sections is about. */
  sound?: (f: Field) => ReactNode | Loaded;
  /** Something in the values that only the page can see is wrong, or null. */
  onProblem?: (key: string, problem: string | null) => void;
  own?: ReactNode;
  /** What has changed in the sections that the person marked before. */
  comments?: Comment[];
}

/** The questions, about a task or about one section of a recording. */
export function Fields(props: { fields: Field[]; said: Said; onChange: (c: Change) => void; around: Around }) {
  const { fields, said, onChange, around } = props,
    { values, written } = said;
  const put = (field: Field, value: Said["values"][string], option?: string) =>
    onChange({ field, option, said: { ...said, values: { ...values, [field.key]: value } } });
  return fields.map((f) => {
    if (f.type === "text")
      return (
        <label key={f.key} className="block space-y-2">
          <Ask f={f} />
          <Textarea
            className="text-base"
            maxLength={LONGEST}
            value={(values[f.key] as string) ?? ""}
            onChange={(e) => put(f, e.target.value)}
          />
        </label>
      );
    if (f.type === "files")
      return (
        <Files
          key={f.key}
          field={f}
          job={around.job}
          value={(values[f.key] ?? []) as Attached[]}
          onChange={(v) => put(f, v)}
        />
      );
    if (f.type === "sections" && around.task.media?.[recording(f, around.task)]?.type === "scene")
      return (
        <div key={f.key}>
          {around.scene?.(recording(f, around.task), {
            field: f,
            value: (values[f.key] ?? []) as Section[],
            onChange: (v) => put(f, v),
            job: around.job,
          })}
        </div>
      );
    if (f.type === "sections")
      return (
        <Sections
          key={f.key}
          field={f}
          around={around}
          value={(values[f.key] ?? []) as Section[]}
          onChange={(v) => put(f, v)}
        />
      );
    const options = optionsOf(f, around.task),
      mine = taken(values[f.key]),
      own = f.type === "choice" && options.find((o) => o.write && mine.includes(o.value));
    return (
      <fieldset key={f.key} className="space-y-2">
        <legend className="mb-2 font-medium">{f.ask}</legend>
        <div className={f.type === "flags" ? "flex flex-wrap gap-2" : "space-y-2"}>
          {options.map((o) => {
            const on = mine.includes(o.value);
            return (
              <Button
                key={o.value}
                type="button"
                variant={on ? "default" : "outline"}
                aria-pressed={on}
                className={cn(
                  "h-auto min-h-11 text-left font-normal whitespace-normal",
                  f.type === "choice" && "w-full justify-between py-3 text-base",
                )}
                onClick={() =>
                  f.type === "choice"
                    ? put(f, o.value, o.value)
                    : put(f, on ? mine.filter((v) => v !== o.value) : [...mine, o.value], o.value)
                }
              >
                <span>{o.label}</span>
                {o.badge && <Badge variant="secondary">{o.badge}</Badge>}
              </Button>
            );
          })}
        </div>
        {own && (
          <div className="space-y-2">
            <Textarea
              autoFocus
              aria-label={own.label}
              className="text-base"
              maxLength={LONGEST}
              value={written[f.key] ?? ""}
              onChange={(e) =>
                onChange({ field: f, said: { values, written: { ...written, [f.key]: e.target.value } } })
              }
            />
            {around.own}
          </div>
        )}
      </fieldset>
    );
  });
}
const Ask = ({ f }: { f: Field }) => (
  <span className="block font-medium">
    {f.ask}
    {f.optional && <span className="font-normal text-muted-foreground"> (optional)</span>}
  </span>
);

const fileAt = (job: string, a: Attached) =>
  `/api/v2/jobs/${encodeURIComponent(job)}/${a.file.split("/").map(encodeURIComponent).join("/")}`;
export function Attachments({ job, all, end }: { job: string; all: Attached[]; end?: (n: number) => ReactNode }) {
  return all.map((a, n) => (
    <div key={a.file} className="flex items-center gap-2 rounded-lg border p-2">
      <div className="min-w-0 flex-1 space-y-1">
        {a.type === "image" ? (
          <img src={fileAt(job, a)} alt={a.name} className="max-h-64 rounded-md" />
        ) : (
          <audio controls preload="metadata" src={fileAt(job, a)} title={a.name} className="w-full" />
        )}
        <p className="truncate text-sm text-muted-foreground">{a.name}</p>
      </div>
      {end?.(n)}
    </div>
  ));
}
function Files(props: { field: Field; job: string; value: Attached[]; onChange: (v: Attached[]) => void }) {
  const { field, job, value } = props;
  const [busy, setBusy] = useState(0),
    [error, setError] = useState("");
  const latest = useRef(value);
  latest.current = value;
  async function add(files: File[]) {
    setError("");
    setBusy(files.length);
    for (const f of files) {
      try {
        const a = await attach(job, f);
        if (!latest.current.some((x) => x.file === a.file)) props.onChange((latest.current = [...latest.current, a]));
      } catch (e) {
        setError(`${f.name}: ${(e as Error).message}`);
      }
      setBusy((n) => n - 1);
    }
  }
  return (
    <div className="space-y-2" role="group" aria-label={field.ask}>
      <Ask f={field} />
      <Attachments
        job={job}
        all={value}
        end={(n) => (
          <Button
            type="button"
            variant="ghost"
            className="size-11"
            aria-label={`Remove ${value[n].name}`}
            onClick={() => props.onChange(value.filter((_, i) => i !== n))}
          >
            <Trash2 />
          </Button>
        )}
      />
      <Button asChild variant="outline" className="h-11 w-full has-focus-visible:ring-[3px]">
        <label>
          {busy ? <Loader className="animate-spin" /> : <Paperclip />} Add an image or a recording
          <input
            type="file"
            className="sr-only"
            accept="image/*,audio/*"
            multiple
            disabled={busy > 0}
            onChange={(e) => {
              add([...(e.target.files ?? [])]).catch(console.error);
              e.target.value = "";
            }}
          />
        </label>
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}.
        </p>
      )}
    </div>
  );
}

/** A time that can be typed. It is taken when it is a time and the person is done. */
function Time(props: { label: string; value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const done = () => {
    const v = text === null ? undefined : seconds(text);
    if (v !== undefined && text !== clock(props.value)) props.onChange(v);
    setText(null);
  };
  return (
    <input
      aria-label={props.label}
      className="h-11 w-24 rounded-md border bg-transparent px-2 text-center text-base tabular-nums outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      value={text ?? clock(props.value)}
      onChange={(e) => setText(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}
function Sections(props: { field: Field; value: Section[]; onChange: (v: Section[]) => void; around: Around }) {
  const { field, value, onChange, around } = props,
    sound = around.sound?.(field);
  const patch = around.task.media?.[recording(field, around.task)]?.type === "patch";
  const [count, setCount] = useState<number>();
  const video = around.task.media?.[recording(field, around.task)]?.type === "video";
  const [chosen, choose] = useState(-1),
    [asked, ask] = useState(0),
    [begun, setBegun] = useState(false),
    [player, setPlayer] = useState<Player>();
  const set = (all: Section[], mine: Section | undefined) => {
    const sorted = all.toSorted((a, b) => a.from - b.from || a.to - b.to);
    onChange(sorted);
    choose(mine ? sorted.indexOf(mine) : -1);
  };
  const look = (n: number) => (choose(n), ask((k) => k + 1));
  const editing: Editing = {
    value,
    chosen,
    asked,
    regions: !!field.regions,
    choose,
    onBegun: setBegun,
    put(n, span, drawn) {
      const end = player?.seconds ?? Infinity,
        mine: Section = {
          ...(value[n] ?? { values: {}, written: {} }),
          ...("region" in span && { region: span.region }),
          from: Math.max(0, span.from),
          to: Math.min(span.to, end),
        };
      if (mine.from < mine.to) set(value[n] ? value.with(n, mine) : [...value, mine], mine);
      if (!drawn) ask((k) => k + 1);
    },
    remove: (n) =>
      set(
        value.filter((_, i) => i !== n),
        undefined,
      ),
  };
  // After the recording was replaced by a shorter one, for example. Half a sample of rounding is no mistake.
  const late =
      patch && count !== undefined
        ? value.findIndex((s) => s.to > count)
        : player
          ? value.findIndex((s) => s.to > player.seconds + 1e-3)
          : -1,
    problem =
      late >= 0
        ? `Section ${late + 1} is not in the ${patch ? "patch" : video ? "video" : "recording"}`
        : begun
          ? "Finish the part you selected a region for, or discard it"
          : patch && !count
            ? "Waiting for patch"
            : null;
  const report = useEffectEvent((key: string, value: string | null) => around.onProblem?.(key, value));
  useEffect(() => report(field.key, problem), [field.key, problem]);
  const inner = field.fields ?? [];
  return (
    <div className="space-y-3" role="group" aria-label={field.ask}>
      <Ask f={field} />
      {sound && typeof sound === "object" && "url" in sound ? (
        patch ? (
          <DiffViewer
            file={required(sound.blob)}
            label={field.ask}
            onCount={setCount}
            marks={value}
            selected={chosen}
            request={asked}
            onSelect={(from, to) => editing.put(value.length, { from, to }, true)}
          />
        ) : (
          <Recording file={sound} video={video} name={field.ask} editing={editing} onPlayer={setPlayer} />
        )
      ) : (
        (sound as ReactNode)
      )}
      {value.length > 0 && (
        <ol className="space-y-2">
          {value.map((s, n) => {
            const on = n === chosen,
              key = keyOf({ ...s, field: field.key }),
              comment = around.comments?.find((c) => c.key === key && c.what?.length),
              why = inner.length ? missing({ fields: inner }, { id: "" }, { ...s, plays: 0, seconds: 0 }) : null;
            return (
              <li
                key={n}
                aria-label={`Section ${n + 1}`}
                className={cn(
                  "space-y-3 rounded-lg border p-2",
                  on && "border-primary",
                  n === late && "border-destructive",
                )}
              >
                <div className="flex items-center gap-1">
                  {patch ? (
                    <Button type="button" variant="outline" onClick={() => look(n)}>
                      {lines(s)}
                    </Button>
                  ) : (
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        className="size-11"
                        aria-label={`Play section ${n + 1}`}
                        disabled={!player}
                        onClick={() => (look(n), required(player).play(s.from, s.to))}
                      >
                        <Play />
                      </Button>
                      <Time
                        label={`Start of section ${n + 1}`}
                        value={s.from}
                        onChange={(from) => editing.put(n, { ...s, from })}
                      />
                      <span className="text-muted-foreground">to</span>
                      <Time
                        label={`End of section ${n + 1}`}
                        value={s.to}
                        onChange={(to) => editing.put(n, { ...s, to })}
                      />
                    </>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    className="ml-auto size-11"
                    aria-label={`Remove section ${n + 1}`}
                    onClick={() => editing.remove(n)}
                  >
                    <Trash2 />
                  </Button>
                </div>
                {comment && (
                  <p role="note" className="rounded-md bg-mark px-2 py-1 text-sm">
                    This part has changed: {required(comment.what).join(", and ")}.
                  </p>
                )}
                {on && field.regions && (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11 w-full"
                    onClick={() =>
                      editing.put(n, {
                        ...s,
                        region: s.region ? undefined : { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
                      })
                    }
                  >
                    {s.region ? "Remove the region" : "Add a region (optional)"}
                  </Button>
                )}
                {inner.length > 0 &&
                  (on ? (
                    <div className="space-y-4 px-1 pb-1">
                      <Fields
                        fields={inner}
                        said={s}
                        around={{ job: around.job, task: { id: "" } }}
                        onChange={({ said }) => onChange(value.with(n, { ...s, ...said }))}
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="block min-h-11 w-full truncate rounded-md px-2 text-left text-sm text-muted-foreground"
                      onClick={() => look(n)}
                    >
                      {why ? <span className="text-destructive">{why}</span> : words(inner, { id: "" }, s).join(" · ")}
                    </button>
                  ))}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

const percent = (v: number) => `${Math.round(v * 100)}%`;
const area = (r: Region) =>
  `region ${percent(r.width)} × ${percent(r.height)}, ${percent(r.x)} from the left and ${percent(r.y)} from the top`;
/** What a person said, in words, for lists. */
export function words(fields: Field[], task: Task, said: Said): string[] {
  return fields.flatMap((f) => {
    const v = said.values[f.key];
    if (!v?.length) return [];
    if (f.type === "text") return [String(v)];
    if (f.type === "files") return [(v as Attached[]).map((a) => a.name).join(", ")];
    if (f.type === "sections")
      return (v as Section[]).map((s) =>
        [
          ...(s.target
            ? [s.target.rig ? s.target.rig.name + " · " + s.target.rig.kind : s.target.object || "Whole scene"]
            : []),
          task.media?.[recording(f, task)]?.type === "patch" ? lines(s) : `${clock(s.from)} to ${clock(s.to)}`,
          ...(s.region ? [area(s.region)] : []),
          ...words(f.fields ?? [], { id: "" }, s),
        ].join(" · "),
      );
    const all = optionsOf(f, task);
    return taken(v).map((x) => said.written[f.key]?.trim() || (all.find((o) => o.value === x)?.label ?? x));
  });
}
