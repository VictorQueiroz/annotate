// What the files of a job are called, and what identifies the thing a person judged.
import { createHash } from "node:crypto";
import type { Task, Job, Seen } from "./jobs.ts";

/**
 * Files that are only ever added: annotations (in "answers" before version 0.3), what people saw when they annotated,
 * the files they attached, the prints of what they judged, a model's labels, and audits.
 */
export const ADDED =
  /^[a-z0-9-]+\/((annotations|answers)\/[^/]+\.json|seen\/[0-9a-f]{16}\.json|files\/[0-9a-f]{64}\.[a-z0-9]+|prints\/[0-9a-f]{16}\.json|labels\/[^/]+\/[^/]+\.jsonl?|audits\/[^/]+\.json)$/;
/** An attached file. Its name is the hash of its content, so it can always be checked. */
export const ATTACHED = /^files\/([0-9a-f]{64})\.([a-z0-9]+)$/;
/** Added files that the index reads. Prints are read when somebody opens the task that needs them. */
export const isRead = (name: string) => ADDED.test(name) && /^[^/]+\/(?!files\/|prints\/).+\.jsonl?$/.test(name);
/** The files that describe a job. All others can wait until somebody opens the task that needs them. */
export const isSmall = (name: string) => isRead(name) || /^[^/]+\/job\.json$/.test(name);

/** A task without its place among the others, or whether it is disabled. Changing those must not make people do it again. */
const shown = ({ category: _, relations: __, disabled: ___, ...task }: Task): Task => task;
/** Identifies what a person saw for a task, including the content of its files. */
export const material = (job: Pick<Job, "source" | "intro" | "fields">, task: Task, files: string[] = []) =>
  createHash("sha256")
    .update(JSON.stringify([job.source, job.intro, job.fields, shown(task), ...(files.length ? [files] : [])]))
    .digest("hex")
    .slice(0, 16);
/** All that `material` stands for. It is kept with the first annotation, so old annotations can still be understood. */
export const seenOf = (job: Pick<Job, "source" | "intro" | "fields">, task: Task, files: string[]): Seen => ({
  source: job.source,
  intro: job.intro,
  fields: job.fields,
  task: shown(task),
  files,
});
/** Proves that an annotation is still what was saved. It covers everything else in the file. */
export const sealOf = ({ seal, ...rest }: object & { seal?: string }) =>
  createHash("sha256").update(JSON.stringify(rest)).digest("hex").slice(0, 32);

const KINDS: [ending: string, type: "image" | "audio", at: number, bytes: string][] = [
  ["png", "image", 0, "\x89PNG"],
  ["jpg", "image", 0, "\xff\xd8\xff"],
  ["gif", "image", 0, "GIF8"],
  ["webp", "image", 8, "WEBP"],
  ["avif", "image", 4, "ftypavif"],
  ["heic", "image", 4, "ftyphei"],
  ["heic", "image", 4, "ftypmif1"],
  ["wav", "audio", 8, "WAVE"],
  ["flac", "audio", 0, "fLaC"],
  ["ogg", "audio", 0, "OggS"],
  ["mp3", "audio", 0, "ID3"],
  ["m4a", "audio", 4, "ftyp"],
  ["webm", "audio", 0, "\x1a\x45\xdf\xa3"],
];
/** What a file is, from its first bytes. Its name could say anything. */
export function kindOf(data: Uint8Array): { ending: string; type: "image" | "audio" } | undefined {
  const start = Buffer.from(data.subarray(0, 16)).toString("latin1");
  const found = KINDS.find(([, , at, bytes]) => start.startsWith(bytes, at));
  if (found) return { ending: found[0], type: found[1] };
  // The first frame of an MP3 or AAC file without a head: eleven bits that are all set, and a layer that exists.
  if (data[0] === 0xff && (data[1]! & 0xe0) === 0xe0) return { ending: data[1]! & 0x06 ? "mp3" : "aac", type: "audio" };
}

/** The id of a task that has a file of its own. Before version 0.3 the folder was called "items". */
export const taskIn = (file: string) => /^(?:tasks|items)\/(.+)\.json$/.exec(file)?.[1];
