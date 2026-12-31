import { required } from "../src/required.ts";
// The list of a job's tasks. It shows what is open, what has changed, what waits for another task, and where files are.
import { Ban, Check, Circle, CloudDownload, Lock, RotateCcw, Search, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { JobInfo, Page, Row } from "../src/api";
import { ask, useAnnotations } from "./connection";
import { begin, filterList, go, keepList, type Filter } from "./route";

const PART = 100;
/** The first `most` rows, also when the backend gives them in parts. */
async function rowsOf(job: string, f: Filter, most: number): Promise<Pick<Page, "rows" | "total">> {
  const rows: Row[] = [];
  for (;;) {
    const query = new URLSearchParams({
        ...f,
        offset: String(rows.length),
        limit: String(Math.min(1000, most - rows.length)),
      }),
      page = await ask<Page>("GET", `jobs/${encodeURIComponent(job)}/tasks?${query}`);
    rows.push(...page.rows);
    if (!page.rows.length || rows.length >= Math.min(most, page.total)) return { rows, total: page.total };
  }
}

function Mark({ row }: { row: Row }) {
  const at = "size-4 shrink-0";
  if (row.problem) return <TriangleAlert aria-label="Has a mistake" className={`${at} text-destructive`} />;
  if (row.disabled) return <Ban aria-label="Disabled" className={`${at} text-muted-foreground`} />;
  if (row.annotated) return <Check aria-label="Annotated" className={`${at} text-primary`} />;
  if (row.changed) return <RotateCcw aria-label="Changed" className={`${at} text-primary`} />;
  if (row.waiting) return <Lock aria-label="Another task comes first" className={`${at} text-muted-foreground`} />;
  return <Circle aria-label="Open" className={`${at} text-muted-foreground`} />;
}
const about = (r: Row) =>
  r.problem ??
  (r.disabled && `Disabled: ${r.disabled}`) ??
  (r.annotated ? null : r.changed ? "Changed since you annotated it" : r.waiting ? "Another task comes first" : null);

export function TaskList({ job, filter }: { job: JobInfo; filter: Filter }) {
  const { overview, online, pending } = useAnnotations(),
    { show, category, search = "" } = filter;
  const [most, setMost] = useState(PART),
    [typed, setTyped] = useState(search),
    [got, setGot] = useState<{ key: string; rows: Row[]; total: number }>(),
    [error, setError] = useState("");
  const key = JSON.stringify([job.id, show, category, search]),
    latest = useRef(filter);
  latest.current = filter;
  useEffect(() => {
    keepList(job.id, latest.current);
    setMost(PART);
  }, [key, job.id]);
  useEffect(() => {
    let gone = false;
    rowsOf(job.id, latest.current, most).then(
      (page) => gone || (setGot({ key, ...page }), setError("")),
      (e: Error) => gone || setError(online ? `${e.message}.` : "The list is shown when the connection is back."),
    );
    return () => {
      gone = true;
    };
  }, [key, job.id, most, overview?.revision, online]);
  const set = (change: Filter) => filterList(job.id, { ...latest.current, ...change });
  // Not with every letter: a search reads all titles.
  useEffect(() => {
    if (typed === search) return;
    const wait = setTimeout(() => filterList(job.id, { ...latest.current, search: typed || undefined }), 250);
    return () => clearTimeout(wait);
  }, [typed, search, job.id]);

  const steps = job.categories.filter((c) => c.tasks),
    titles = new Map(job.categories.map((c) => [c.path, c.title]));
  const shows: [Filter["show"], string][] = [
    [undefined, "All"],
    ["open", "Open"],
    ["changed", job.changed ? `Changed (${job.changed})` : "Changed"],
    ["annotated", "Annotated"],
    ...(job.disabled || show === "disabled"
      ? [["disabled", `Disabled (${job.disabled})`] as [Filter["show"], string]]
      : []),
  ];
  const rows = got?.key === key ? got.rows : undefined;
  return (
    <div className="space-y-4 pt-2">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">{job.title}</h1>
        {job.intro && <p className="whitespace-pre-line text-muted-foreground">{job.intro}</p>}
      </div>
      {job.tasks > 0 && (
        <Button
          className="h-12 w-full text-base"
          onClick={() => {
            begin(job.id, { category }).catch(console.error);
          }}
        >
          {!job.annotated ? "Start" : job.annotated < job.tasks ? "Continue" : "Review the annotations"}
          {category && ` with ${titles.get(category) ?? category}`}
        </Button>
      )}
      <div className="space-y-2">
        <label className="flex h-11 items-center gap-2 rounded-md border px-3 focus-within:ring-[3px] focus-within:ring-ring/50">
          <Search className="size-4 text-muted-foreground" />
          <input
            type="search"
            aria-label="Search tasks"
            placeholder="Search tasks"
            className="min-w-0 flex-1 bg-transparent text-base outline-none"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        <div className="flex gap-1 overflow-x-auto" role="group" aria-label="Show">
          {shows.map(([value, label]) => (
            <Button
              key={label}
              variant={show === value ? "default" : "outline"}
              aria-pressed={show === value}
              className="h-11 flex-1 px-3 font-normal"
              onClick={() => set({ show: value })}
            >
              {label}
            </Button>
          ))}
        </div>
        {steps.length > 0 && (
          <select
            aria-label="Category"
            className="h-11 w-full rounded-md border bg-background px-3 text-base outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            value={category ?? ""}
            onChange={(e) => set({ category: e.target.value || undefined })}
          >
            <option value="">All categories</option>
            {steps.map((c) => (
              <option key={c.path} value={c.path}>
                {"\u00a0\u00a0\u00a0".repeat(c.path.split("/").length - 1)}
                {c.title} ({c.annotated} of {c.tasks})
              </option>
            ))}
          </select>
        )}
      </div>
      {error && (
        <p role="alert" className="text-center text-sm text-muted-foreground">
          {error}
        </p>
      )}
      {!rows && !error && <p className="py-6 text-center text-muted-foreground">Loading…</p>}
      {rows && !rows.length && (
        <p className="py-6 text-center text-muted-foreground">
          {search
            ? "Nothing found."
            : show === "open"
              ? "Everything is annotated."
              : show === "changed"
                ? "Nothing has changed since you annotated it."
                : show === "annotated"
                  ? "Nothing is annotated yet."
                  : show === "disabled"
                    ? "No task is disabled."
                    : "There are no tasks here."}
        </p>
      )}
      {rows && rows.length > 0 && (
        <>
          <ul aria-label="Tasks" className="-mx-2">
            {rows.map((r) => {
              // One that is still on its way to the computer.
              const row = pending.some((p) => p.job === job.id && p.task === r.id) ? { ...r, annotated: true } : r,
                small = [row.category && titles.get(row.category), about(row)].filter(Boolean).join(" · ");
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    className="flex min-h-13 w-full items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-accent"
                    onClick={() => go(job.id, r.id)}
                  >
                    <Mark row={row} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{r.title ?? r.id}</span>
                      {small && <span className="block truncate text-sm text-muted-foreground">{small}</span>}
                    </span>
                    {r.state !== "here" && (
                      <CloudDownload
                        aria-label="Downloaded when you open it"
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          {rows.length < required(got).total && (
            <Button variant="outline" className="h-11 w-full" onClick={() => setMost(rows.length + PART)}>
              Show more ({rows.length.toLocaleString()} of {required(got).total.toLocaleString()})
            </Button>
          )}
        </>
      )}
    </div>
  );
}
