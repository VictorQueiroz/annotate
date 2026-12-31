// What the backend tells its clients: the web page, the Mac app and scripts. API.md describes the same over HTTP.
import type { Agreed } from "./agreement.ts";
import type { Estimate } from "./audit.ts";
import type { Annotation, Category, Field, Relation, Saved, Seen, Task } from "./jobs.ts";
import type { State } from "./store.ts";

export interface AuditInfo {
  id: string;
  question: string;
  model: string;
  at: string;
  tasks: number;
  annotated: number;
}
export interface RunInfo {
  id: string;
  model: string;
  at: string;
  labelled: number;
}
export interface CategoryInfo extends Pick<Category, "title" | "intro"> {
  /** Such as "speech/turns". */
  path: string;
  /** With those of its sub-categories. */
  tasks: number;
  annotated: number;
}
export interface JobInfo {
  id: string;
  title: string;
  intro?: string;
  source?: string;
  fields: Field[];
  /** All categories and sub-categories in the order of the work. Empty when the job has none. */
  categories: CategoryInfo[];
  /** Without the disabled ones. */
  tasks: number;
  annotated: number;
  disabled: number;
  /** Tasks the person annotated, but for something that has changed since. They are open again. */
  changed: number;
  audits: AuditInfo[];
  runs: RunInfo[];
}
export interface Labelling {
  job: string;
  model: string;
  done: number;
  total: number;
  /** Tasks the model could not label. */
  unable: number;
  running: boolean;
  error?: string;
}
export interface Overview {
  /** Tells projects apart that use the same address. */
  project: string;
  title: string;
  annotator: string;
  revision: number;
  /** Tasks that are new or changed and not read yet. Numbers may still change while it is above 0. */
  unread: number;
  remote: boolean;
  /** Whether the remote is being compared now. New jobs may still come. */
  syncing: boolean;
  jobs: JobInfo[];
  problems: { file: string; all: string[] }[];
  labelling: Labelling | null;
}
export interface Row {
  id: string;
  title: string | null;
  category: string | null;
  /** "lfs" and "remote" tasks are downloaded when somebody opens them. */
  state: State;
  problem: string | null;
  /** Why it is disabled. Nobody can annotate it then. */
  disabled: string | null;
  annotated: boolean;
  /** The person annotated it, but for something that has changed since. It is open again. */
  changed: boolean;
  /** Another task has to be annotated first. */
  waiting: boolean;
}
/** A relation as it looks from one of its two tasks. */
export interface Linked extends Relation {
  title: string | null;
  annotated: boolean;
  /** The relation is written in the other task: that one comes after this one, or is a part of it. */
  back: boolean;
}
export interface Page {
  revision: number;
  /** How many tasks the whole list has. */
  total: number;
  offset: number;
  rows: Row[];
}
export interface Detail {
  job: string;
  id: string;
  /** Missing while the task's own file is not here. */
  task: Task | null;
  /** Identifies what the person sees. An annotation has to repeat it. */
  material: string | null;
  /** The SHA-256 of each file in `task.media`. A client checks what it received before it shows it. */
  files: string[];
  state: State;
  problem: string | null;
  /** Why it is disabled. It is shown, and cannot be annotated. */
  disabled: string | null;
  /** How it stands to other tasks. */
  relations: Linked[];
  /** Tasks that have to be annotated first. Until then this one is shown, and cannot be annotated. */
  waiting: string[];
  /** Its place in the list, from 0. */
  at: number;
  total: number;
  before: string | null;
  after: string | null;
  /** `printed` says whether there are prints of what was judged, so that a client can make them if there are none. */
  annotation: (Annotation & { at: string; save: string; printed: boolean }) | null;
  /** Set when the person annotated, but for something that has changed since. The task is open again. */
  reopened: { at: string; changes: string[] } | null;
  /** How many annotations the person gave to this task in all. `GET …/history` has them. */
  given: number;
  /** The next tasks without an annotation, so a client can go on while it is offline. */
  next: Detail[];
}
/** One annotation in the history of a task. */
export interface Past extends Saved {
  /** Whether it was given for what the task is now. */
  current: boolean;
  /** What is different now, in words. */
  changes: string[];
  /** What the person saw. Null for annotations from before version 0.3. */
  seen: Seen | null;
}
export interface SaveRequest {
  /** 16 hex digits that the client makes up. The same annotation sent twice is stored once. */
  save: string;
  job: string;
  task: string;
  material: string;
  annotation: Annotation;
}
export interface Report {
  job: string;
  audit: string;
  question: string;
  ask: string;
  model: string;
  annotator: string;
  /** All tasks of the audit: the labelled ones at that time. */
  tasks: number;
  picked: number;
  annotated: number;
  /** Picked tasks that changed since. The margins do not hold with any. */
  changed: number;
  /** Picked tasks that were disabled before they were annotated. The margins do not hold with any. */
  disabled: number;
  /** Only a complete audit has numbers. Looking earlier and stopping would make the margins too small. */
  complete: boolean;
  /** How often the model and the person agree. */
  agreement: Estimate | null;
  values: { value: string; label: string; model: number; estimate: Estimate }[];
  /** What the model said and the person did not. */
  mistakes: { model: string | null; person: string; count: number; tasks: string[] }[];
}
export interface Imported {
  job: string;
  runs: number;
  /** All steps that were found. */
  steps: number;
  /** The tasks that were written, or were there already. */
  tasks: number;
  /** Spans without a model's words or a tool. */
  passed: number;
  /** Files that are no traces. */
  unknown: string[];
}
/** How far two people agree on one question, or on one option of a question that takes several. */
export interface AgreementOn extends Agreed {
  question: string;
  ask: string;
  option?: string;
  different: { task: string; a: string; b: string }[];
}
export interface Agreement {
  job: string;
  /** How many tasks each person annotated, as they are now. */
  annotators: Record<string, number>;
  pairs: { a: string; b: string; tasks: number; on: AgreementOn[] }[];
  /** Questions that have no options to compare. */
  left: string[];
}
export type Event =
  { type: "changed"; revision: number } | { type: "labelling"; labelling: Labelling } | { type: "saved"; saved: Saved };
