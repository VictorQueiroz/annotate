import { useEffectEvent } from "react";
import { required } from "../src/required.ts";
import { Check, ChevronLeft, ChevronRight, CircleHelp, CloudOff, Loader, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { Detail, JobInfo, Linked, Past } from "../src/api";
import type { Annotation, Said } from "../src/jobs";
import { Clip } from "./clip";
import { close, draftOf, known, nextOpen, open, settled, start, submit, useAnnotations } from "./connection";
import { History, historyOf, when } from "./history";
import { Intro, Offer } from "./intro";
import { compare, print, sentences, type Comment } from "./prints";
import { begin, go, goToList, INTRO, useRoute } from "./route";
import { TaskView } from "./task";
import { TaskList } from "./tasks";
import "./index.css";

function Status() {
  const { online, pending, overview } = useAnnotations();
  if (!online)
    return (
      <Badge variant="destructive">
        <CloudOff /> Offline{pending.length > 0 && `, ${pending.length} kept here`}
      </Badge>
    );
  if (pending.length)
    return (
      <Badge variant="secondary">
        <Loader className="animate-spin" /> Saving {pending.length}
      </Badge>
    );
  return (
    <Badge variant="outline">
      <Check /> {overview?.jobs.some((j) => j.annotated) ? "Saved" : "Connected"}
    </Badge>
  );
}

/** Counts annotations that are still on their way. */
const useCount = (job: JobInfo) =>
  Math.min(job.tasks, job.annotated + useAnnotations().pending.filter((p) => p.job === job.id && p.first).length);

/** The steps of a job, with how far each one is. */
function Steps({ job }: { job: JobInfo }) {
  const steps = job.categories.filter((c) => c.tasks);
  if (!steps.length) return null;
  return (
    <ol className="-mx-2">
      {steps.map((c) => (
        <li key={c.path}>
          <button
            type="button"
            className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-accent"
            style={{ paddingLeft: `${c.path.split("/").length * 1.25 - 0.75}rem` }}
            onClick={() => {
              begin(job.id, { category: c.path }).catch(console.error);
            }}
          >
            <span className="flex-1">{c.title}</span>
            {c.annotated === c.tasks && <Check aria-label="Finished" className="size-4 text-primary" />}
            <span className="text-sm text-muted-foreground tabular-nums">
              {c.annotated} of {c.tasks}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function JobCard({ job }: { job: JobInfo }) {
  const annotated = useCount(job),
    open = annotated < job.tasks;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">{job.title}</CardTitle>
        {job.intro && <CardDescription className="text-base whitespace-pre-line">{job.intro}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-4">
        {job.audits
          .filter((a) => a.annotated < a.tasks)
          .map((a) => (
            <Button
              key={a.id}
              className="h-auto min-h-12 w-full text-base"
              onClick={() => {
                begin(job.id, { audit: a.id }).catch(console.error);
              }}
            >
              Check the model ({a.annotated} of {a.tasks})
            </Button>
          ))}
        <Progress aria-label="Annotated" value={job.tasks ? (100 * annotated) / job.tasks : 100} />
        {job.tasks ? (
          <Button
            className="h-12 w-full text-base"
            onClick={() => {
              begin(job.id).catch(console.error);
            }}
          >
            {!annotated ? "Start" : open ? "Continue" : "Review the annotations"} ({annotated} of {job.tasks})
          </Button>
        ) : (
          <p className="text-muted-foreground">All tasks are disabled.</p>
        )}
        {job.changed > 0 && (
          <Button
            variant="outline"
            className="h-auto min-h-11 w-full whitespace-normal"
            onClick={() => goToList(job.id, { show: "changed" })}
          >
            <RotateCcw />
            {job.changed === 1 ? "1 task has changed" : `${job.changed} tasks have changed`} since you annotated
          </Button>
        )}
        <Steps job={job} />
        <Button variant="ghost" className="h-11 w-full text-muted-foreground" onClick={() => goToList(job.id, {})}>
          All tasks
        </Button>
      </CardContent>
    </Card>
  );
}

/** Where a task is among the categories, and what the last of them is about. */
function Place({ job, path }: { job: JobInfo; path: string }) {
  const parts = path.split("/"),
    all = parts.flatMap((_, n) => job.categories.find((c) => c.path === parts.slice(0, n + 1).join("/")) ?? []);
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium text-primary">{all.map((c) => c.title).join(" › ")}</p>
      {all.at(-1)?.intro && (
        <p className="text-sm whitespace-pre-line text-muted-foreground">{required(all.at(-1)).intro}</p>
      )}
    </div>
  );
}
const how = (r: Linked) =>
  r.kind === "after"
    ? r.back
      ? "Comes before"
      : "Comes after"
    : r.kind === "part"
      ? r.back
        ? "Has the part"
        : "Is a part of"
      : r.as
        ? `Related, ${r.as}`
        : "Related";
function Relations({ d, to }: { d: Detail; to: (task: string) => void }) {
  if (!d.relations.length) return null;
  return (
    <ul className="-mx-2 border-t pt-2" aria-label="Other tasks">
      {d.relations.map((r) => (
        <li key={`${r.kind} ${r.back} ${r.task}`}>
          <button
            type="button"
            className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent"
            onClick={() => to(r.task)}
          >
            <span className="shrink-0 text-muted-foreground">{how(r)}</span>
            <span className="min-w-0 flex-1 truncate">{r.title ?? r.task}</span>
            {r.annotated && <Check aria-label="Annotated" className="size-4 text-primary" />}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Shows the jobs that still need an annotation. Finished ones are folded away. */
function Jobs({ jobs }: { jobs: JobInfo[] }) {
  const { pending } = useAnnotations();
  const finished = (j: JobInfo) => j.annotated + pending.filter((p) => p.job === j.id && p.first).length >= j.tasks;
  const done = jobs.filter(finished),
    open = jobs.filter((j) => !done.includes(j));
  return (
    <>
      {open.map((j) => (
        <JobCard key={j.id} job={j} />
      ))}
      {!open.length && <p className="py-10 text-center text-muted-foreground">Nothing to annotate now.</p>}
      {done.length > 0 && (
        <details>
          <summary className="py-3 text-muted-foreground">Finished ({done.length})</summary>
          <div className="space-y-4">
            {done.map((j) => (
              <JobCard key={j.id} job={j} />
            ))}
          </div>
        </details>
      )}
    </>
  );
}

function JobView({ job, id, audit }: { job: JobInfo; id: string; audit?: string }) {
  const state = useAnnotations(),
    d = known(state, job.id, id, audit);
  const [plays, setPlays] = useState<Record<string, number>>({}),
    [last, setLast] = useState<Past>(),
    /** What is different now in each part that the person annotated. Undefined while it is compared. */
    [found, setFound] = useState<{ save: string; material: string; comments: Comment[] }>();
  // What the person said about the task before it changed. They decide whether it still helps.
  const reopened = d?.reopened?.at;
  useEffect(() => {
    if (d?.job && d.id && reopened)
      historyOf({ job: d.job, id: d.id }).then(
        ([p]) => p && setLast(p),
        () => {},
      );
  }, [job.id, id, reopened, d?.material, d?.job, d?.id]);
  const replaced = !!d?.task && !!d.reopened && last?.task === id && !last.current && !!last.seen?.files.length;
  useEffect(() => {
    if (!replaced || d.files.join() === required(last.seen).files.join()) return;
    let gone = false;
    const { save, seen } = last,
      done = (comments: Comment[]) => gone || setFound({ save, material: required(d.material), comments });
    compare(d, { ...required(seen), save }).then(done, () => done([]));
    return () => {
      gone = true;
    };
  }, [replaced, last, d]);
  // An annotation from the Mac app, or from a page that was closed too soon, has no prints yet.
  const bare = d?.annotation && !d.annotation.printed ? d.annotation : null;
  const printMissing = useEffectEvent(() => {
    if (bare) print(required(d), job.fields, bare).catch(() => {});
  });
  useEffect(() => printMissing(), [bare?.save]);
  useEffect(() => {
    scrollTo(0, 0);
    open(job.id, id, audit).catch(console.error);
    return () => {
      close();
    };
  }, [job.id, id, audit]);
  if (!d)
    return (
      <p className="py-10 text-center text-muted-foreground">
        {state.error
          ? "This task cannot be shown."
          : state.online
            ? "Loading…"
            : "This task is shown when the connection is back."}
      </p>
    );
  if (!d.task || !d.material)
    return <p className="py-10 text-center">{d.problem ?? "This task is not downloaded yet."}</p>;
  const { task } = d,
    seen = `${job.id} ${id} ${d.material}`,
    waiting = state.pending.findLast((p) => p.job === job.id && p.task === id && p.material === d.material),
    old = waiting?.annotation ?? d.annotation ?? undefined,
    draft = draftOf(job.id, id),
    mine = draft?.material === d.material;
  const comments = found?.save === last?.save && found?.material === d.material ? found?.comments : undefined,
    other = replaced && d.files.join() !== required(last.seen).files.join();
  const list = (all: string[]) => all.map((c) => <p key={c}>{c}.</p>);
  const earlier =
    draft && !mine
      ? { said: draft, words: <p className="font-medium">This task has changed since you began it.</p> }
      : d.reopened && !waiting && last?.task === id
        ? {
            said: last as Said,
            comments,
            words: (
              <>
                <p className="font-medium">This has changed since you annotated it on {when(last.at)}.</p>
                {list(d.reopened.changes)}
                {comments && list(sentences(comments))}
                {comments && !comments.length && <p>Nothing was kept to tell which part of it changed.</p>}
                {other && !comments && <p className="text-muted-foreground">Comparing what you annotated…</p>}
              </>
            ),
          }
        : undefined;
  const to = (task: string) => go(job.id, task, ...(audit ? [audit] : []));
  function save(annotation: Annotation, next: boolean) {
    submit(required(d), annotation);
    if (!next) return;
    const open = nextOpen(job.id, id, audit);
    if (open) return to(open);
    // This annotation may have opened a task that had to wait for it.
    const here = location.hash;
    settled()
      .then((yes) => (yes ? begin(job.id, { audit, onlyOpen: true }) : Promise.reject(new Error("offline"))))
      .catch(() => {
        location.hash === here && go();
      });
  }
  const step = (by: number) => {
    const other = by < 0 ? d.before : d.after;
    return (
      <Button variant="ghost" className="h-11" disabled={!other} onClick={() => to(required(other))}>
        {by < 0 && <ChevronLeft />} {by < 0 ? "Previous" : "Next"} {by > 0 && <ChevronRight />}
      </Button>
    );
  };
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        {(!inApp || old) && (
          <p className="text-sm text-muted-foreground">
            {!inApp && `${d.at + 1} of ${d.total}${audit ? " in this check" : ""}${old ? " · " : ""}`}
            {old && `${inApp ? "A" : "a"}nnotated${d.disabled ? "" : ". A new annotation replaces it"}`}
          </p>
        )}
        {task.category && <Place job={job} path={task.category} />}
        {task.title && <h1 className="text-xl font-semibold">{task.title}</h1>}
      </div>
      {task.video && (
        <Clip {...task.video} onPlayed={() => setPlays((p) => ({ ...p, [seen]: (p[seen] ?? old?.plays ?? 0) + 1 }))} />
      )}
      {d.disabled && (
        <div role="status" className="space-y-1 rounded-lg border px-3 py-2 text-sm">
          <p className="font-medium">This task is disabled, so there is nothing to do here.</p>
          <p>{d.disabled}</p>
          {d.annotation && <p>What you said is kept. It counts again when the task is enabled.</p>}
        </div>
      )}
      {!d.disabled && d.waiting[0] !== undefined && (
        <div role="status" className="space-y-2 rounded-lg border border-primary px-3 py-2 text-sm">
          <p>Another task comes first. What you say there may matter here.</p>
          <Button variant="outline" className="h-11 w-full" onClick={() => to(d.waiting[0])}>
            Open it
          </Button>
        </div>
      )}
      <TaskView
        key={seen}
        job={job}
        d={d}
        task={task}
        begin={mine ? draft : old}
        old={!!old}
        earlier={earlier}
        plays={plays[seen] ?? old?.plays ?? 0}
        onSave={save}
      />
      <Relations d={d} to={to} />
      <History d={d} />
      {!inApp && (
        <div className="flex justify-between">
          {step(-1)}
          {step(1)}
        </div>
      )}
    </div>
  );
}

/** an-nota-te: "nota" is Latin for "mark". */
const Wordmark = () => (
  <span className="text-lg font-semibold tracking-tight">
    an<span className="rounded-[3px] bg-mark box-decoration-clone px-px">nota</span>te
  </span>
);

/** The Mac app shows only the task. It has its own list and buttons around it. */
const inApp = new URLSearchParams(location.search).has("app");

function App() {
  const { overview, error } = useAnnotations(),
    {
      parts: [jobId, taskId, audit],
      filter,
    } = useRoute();
  const job = overview?.jobs.find((j) => j.id === jobId);
  if (inApp)
    return (
      <div className="mx-auto max-w-2xl px-4 py-6">
        {error && (
          <p role="alert" className="mb-4 rounded-lg border border-destructive px-3 py-2 text-sm">
            {error}
          </p>
        )}
        {job && taskId ? (
          <JobView job={job} id={taskId} audit={audit} />
        ) : (
          <p className="py-10 text-center text-muted-foreground">
            {overview ? "Nothing to annotate now." : "Connecting…"}
          </p>
        )}
      </div>
    );
  return (
    <div className="mx-auto max-w-2xl px-4 pb-[max(2rem,env(safe-area-inset-bottom))]">
      <header className="sticky top-0 z-10 -mx-4 flex h-13 items-center justify-between bg-background/95 px-4">
        {job && taskId ? (
          <Button variant="ghost" className="-ml-3 h-11" onClick={() => goToList(job.id)}>
            <ChevronLeft /> All tasks
          </Button>
        ) : job || jobId === INTRO ? (
          <Button variant="ghost" className="-ml-3 h-11" onClick={() => go()}>
            <ChevronLeft /> All jobs
          </Button>
        ) : (
          <span className="flex min-w-0 items-baseline gap-2">
            <Wordmark />
            {overview && overview.title !== "Annotations" && (
              <span className="truncate text-muted-foreground">{overview.title}</span>
            )}
          </span>
        )}
        <span className="flex shrink-0 items-center">
          <Status />
          {jobId !== INTRO && (
            <Button
              variant="ghost"
              className="-mr-3 size-11 [&_svg:not([class*='size-'])]:size-5"
              aria-label="What you can do here"
              onClick={() => go(INTRO)}
            >
              <CircleHelp />
            </Button>
          )}
        </span>
      </header>
      {error && (
        <p role="alert" className="mb-4 rounded-lg border border-destructive px-3 py-2 text-sm">
          {error}
        </p>
      )}
      {job && taskId ? (
        <JobView job={job} id={taskId} audit={audit} />
      ) : job ? (
        <TaskList key={job.id} job={job} filter={filter} />
      ) : jobId === INTRO ? (
        <Intro />
      ) : (
        <div className="space-y-4 pt-2">
          <Offer />
          {overview ? (
            <Jobs jobs={overview.jobs} />
          ) : (
            <p className="py-10 text-center text-muted-foreground">Connecting…</p>
          )}
        </div>
      )}
    </div>
  );
}

start();
createRoot(required(document.getElementById("root"))).render(<App />);
