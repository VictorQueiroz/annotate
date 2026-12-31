import { useEffectEvent } from "react";
import { required } from "../src/required.ts";
import { Loader } from "lucide-react";
import { lazy, Suspense, useMemo, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { Detail, JobInfo } from "../src/api";
import {
  missing as lacks,
  optionsOf,
  recording,
  refit,
  type Annotation,
  type Field,
  type Media,
  type Said,
  type Task,
} from "../src/jobs";
import { keepDraft, useAnnotations } from "./connection";
import { Fields, type Change } from "./fields";
import type { Comment } from "./prints";
import { address, useFile, type Got, type Loaded } from "./media";
import { DiffViewer } from "./diff";
import { Recording } from "./recording";

const Scene = lazy(() => import("./scene"));
const Wait = ({ got }: { got: Got }) =>
  got && "problem" in got ? (
    <p role="alert" className="rounded-lg bg-secondary px-3 py-2 text-sm">
      {got.problem}.
    </p>
  ) : (
    <p className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
      <Loader className="size-4 animate-spin" /> Getting the file
    </p>
  );
/** Gets a file and tells the task about it. It draws the file, unless a question about its sections does. */
function Shown(props: { d: Detail; n: number; media: Media; quiet: boolean; onGot: (n: number, got: Got) => void }) {
  const { d, n, media, quiet, onGot } = props,
    { online } = useAnnotations(),
    got = useFile(d, n, online);
  const notify = useEffectEvent(onGot);
  useEffect(() => notify(n, got), [n, got]);
  if (quiet) return null;
  if (!got || "problem" in got) return <Wait got={got} />;
  if (media.type === "patch") return <DiffViewer file={required(got.file.blob)} label={media.alt ?? media.file} />;
  return media.type === "image" ? (
    <img src={got.file.url} alt={media.alt ?? ""} className="w-full rounded-lg" />
  ) : (
    <Recording file={got.file} name={media.alt} />
  );
}

/**
 * Draws any task of any job. A tap that completes the annotation saves it and moves on. A job where a tap cannot complete
 * it, because something is written, marked or added, or there are only flags, has a button for that.
 */
export function TaskView(props: {
  job: JobInfo;
  d: Detail;
  task: Task;
  /** What the person said for this task as it is now, saved or not. */
  begin: Said | undefined;
  /** It is saved. A change to it can be saved at once. */
  old: boolean;
  /** What the person said for an earlier version of the task. They can start from it. */
  earlier?: { said: Said; words: ReactNode; comments?: Comment[] };
  plays: number;
  onSave: (annotation: Annotation, next: boolean) => void;
}) {
  const { job, task, d, old } = props;
  const [said, setSaid] = useState<Said>(props.begin ?? { values: {}, written: {} }),
    [hint, setHint] = useState(""),
    [used, setUsed] = useState(false),
    [files, setFiles] = useState<Record<number, Got>>({}),
    [problems, setProblems] = useState<Record<string, string | null>>({});
  const since = useRef(Date.now());
  const annotation = (s = said): Annotation => ({
    values: Object.fromEntries(
      job.fields.map((f) => [f.key, s.values[f.key] ?? (f.type === "choice" || f.type === "text" ? "" : [])]),
    ),
    written: s.written,
    plays: props.plays,
    seconds: (Date.now() - since.current) / 1000,
  });
  const about = new Set(job.fields.filter((f) => f.type === "sections").map((f) => recording(f, task)));
  // Nobody judges what they have not seen, or what is not there any more.
  const media = useMemo(() => task.media ?? [], [task.media]),
    unseen = media.flatMap((m, n) => (m.type === "video" && !about.has(n) ? [] : [files[n] ?? null])),
    bad = unseen.find((g) => g && "problem" in g);
  const resources = useMemo(() => {
    const map = new Map<string, Loaded>();
    for (const [i, m] of media.entries())
      if (m.type === "resource") {
        const got = files[i];
        if (!got || !("file" in got)) return;
        map.set(m.file, got.file);
      }
    return map;
  }, [files, media]);
  const scene = (n: number, marks?: import("./scene").Marks) => {
    const got = files[n],
      m = media[n],
      key = "scene:" + n + ":" + (marks?.field.key ?? "");
    if (!got || !("file" in got) || !resources) return <Wait got={got} />;
    return (
      <Suspense fallback="Opening scene…">
        <Scene
          file={got.file}
          name={m.file}
          label={marks?.field.ask ?? m.alt ?? m.file}
          resources={resources}
          marks={marks}
          problem={(p) => setProblems((all) => ({ ...all, [key]: p }))}
        />
      </Suspense>
    );
  };
  const opening = media.some(
    (m, n) => m.type === "scene" && !Object.keys(problems).some((k) => k.startsWith("scene:" + n + ":")),
  );
  const blocked = d.disabled
    ? "This task is disabled"
    : d.waiting.length
      ? "Another task comes first"
      : bad
        ? (bad as { problem: string }).problem
        : unseen.includes(null)
          ? "Getting the file"
          : opening
            ? "Opening scene"
            : (Object.values(problems).find((p) => p) ?? null);
  const missing = (s = said) => lacks(job, task, annotation(s));
  const why = blocked ?? missing();
  const tap =
    job.fields.some((f) => f.type === "choice") && job.fields.every((f) => f.type === "choice" || f.type === "flags");

  function set(next: Said) {
    setSaid(next);
    keepDraft(d.job, d.id, { material: required(d.material), ...next });
  }
  function change({ said: next, field, option }: Change) {
    set(next);
    setHint("");
    if (!tap || option === undefined) return;
    const left = blocked ?? missing(next);
    if (field.type === "flags") {
      if (old && !left) props.onSave(annotation(next), false);
      return;
    }
    const own = optionsOf(field, task).find((o) => o.value === option)?.write;
    if (left && left !== "Choose an answer") setHint(left);
    if (!own && !left) props.onSave(annotation(next), true);
  }
  const done = (
    <Button className="h-11 w-full text-base" disabled={!!why} onClick={() => props.onSave(annotation(), true)}>
      {why ?? "Save and continue"}
    </Button>
  );
  const sound = (f: Field): ReactNode | Loaded => {
    const got = files[recording(f, task)] ?? null;
    return got && "file" in got ? got.file : <Wait got={got} />;
  };
  const several = new Set(task.text?.map((t) => t.who)).size > 1;

  return (
    <div className="space-y-5">
      {props.earlier && !used && (
        <div role="status" className="space-y-2 rounded-lg border border-primary px-3 py-2 text-sm">
          {props.earlier.words}
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full"
            onClick={() => {
              setUsed(true);
              set(refit(job.fields, task, required(props.earlier).said));
            }}
          >
            Start from what you had
          </Button>
        </div>
      )}
      {media.map((m, n) =>
        m.type === "video" && !about.has(n) ? (
          <video
            key={n}
            controls
            playsInline
            preload="metadata"
            src={address(d, n)}
            title={m.alt}
            className="w-full rounded-lg"
          />
        ) : (
          <Shown
            key={n}
            d={d}
            n={n}
            media={m}
            quiet={about.has(n) || m.type === "scene" || m.type === "resource"}
            onGot={(n, got) => setFiles((all) => ({ ...all, [n]: got }))}
          />
        ),
      )}
      {media.map((m, n) => m.type === "scene" && !about.has(n) && <div key={n}>{scene(n)}</div>)}
      {task.text && (
        <p className="border-l-2 pl-3 leading-relaxed wrap-anywhere whitespace-pre-wrap text-muted-foreground">
          {task.text.map((t, i) => (
            <span key={i}>
              {several && t.who !== required(task.text)[i - 1]?.who && (
                <b className="font-medium text-foreground">
                  {i > 0 && "\n"}
                  {t.who}:{" "}
                </b>
              )}
              {t.marked ? <mark className="rounded-sm bg-mark py-0.5 text-foreground">{t.words}</mark> : t.words}{" "}
            </span>
          ))}
        </p>
      )}
      {task.note && <p className="rounded-lg bg-secondary px-3 py-2 text-sm">{task.note}</p>}
      <Fields
        fields={job.fields}
        said={said}
        onChange={change}
        around={{
          job: job.id,
          task,
          sound,
          scene,
          own: tap && done,
          comments: props.earlier?.comments,
          onProblem: (key, p) => setProblems((all) => ({ ...all, [key]: p })),
        }}
      />
      {(!tap || blocked) && done}
      {hint && !blocked && why && (
        <p role="alert" className="text-center text-sm font-medium text-destructive">
          {hint}.
        </p>
      )}
    </div>
  );
}
