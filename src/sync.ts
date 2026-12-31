import { required } from "./required.ts";
import { readFile } from "node:fs/promises";
import { put } from "./disk.ts";
import { ADDED, isSmall } from "./layout.ts";
import { folders, hash, hashOf, type Folder, type Storage } from "./storage.ts";
import { JOB_ID, safePath } from "./validate.ts";

export interface Synced {
  pulled: string[];
  pushed: string[];
  /** Changed on both sides since the last time. Neither side was touched. */
  conflicts: string[];
}
export type Known = Record<string, { local: string; remote: string }>;
const ours = (n: string) => safePath(n) && n.includes("/") && JOB_ID.test(n.split("/")[0]);
/** The files of all jobs, with their versions. */
async function listed(s: Storage) {
  const all = new Map<string, string>();
  for await (const { dir, files } of s.list())
    for (const f of files) if (ours(`${dir}/${f.name}`)) all.set(`${dir}/${f.name}`, f.version);
  return all;
}

/**
 * Makes two storages hold the same files. Annotations are only ever added. Any other file follows the side that
 * changed since the last time, which `memory` records. Nothing is deleted: a file that one side lacks is copied to it.
 *
 * With `later`, files that are only in `far` stay there, except the jobs and the annotations. `later` gets the list of all
 * files in `far`, so they can be downloaded when somebody needs them. `came` has the files that were downloaded
 * since the last time, so they are not read again.
 */
export async function sync(
  near: Storage,
  far: Storage,
  memory: string,
  prefer?: "local" | "remote",
  later?: (folders: Iterable<Folder>) => Promise<void>,
  came: Known = {},
): Promise<Synced> {
  const known = JSON.parse(await readFile(memory, "utf8").catch(() => "{}")) as Known;
  for (const name of Object.keys(came)) {
    known[name] = came[name];
    delete came[name];
  }
  const there = await listed(far),
    here = await listed(near),
    out: Synced = { pulled: [], pushed: [], conflicts: [] };

  const pull = async (name: string, data?: Uint8Array) => {
    data ??= await far.read(name);
    await near.write(name, data);
    known[name] = { local: hash(data), remote: required(there.get(name)) };
    out.pulled.push(name);
  };
  const push = async (name: string) => {
    const data = await near.read(name);
    known[name] = { local: hash(data), remote: await far.write(name, data) };
    out.pushed.push(name);
  };
  async function one(name: string) {
    if (!here.has(name)) return later && !isSmall(name) ? undefined : pull(name);
    if (!there.has(name)) return push(name);
    if (ADDED.test(name)) return;
    const local = await hashOf(near, name),
      version = required(there.get(name)),
      last = known[name];
    if (last?.local === local && last.remote === version) return;
    if (last?.remote === version) return push(name);
    if (last?.local === local) return pull(name);
    const data = await far.read(name);
    if (hash(data) === local) known[name] = { local, remote: version };
    else if (prefer === "local") await push(name);
    else if (prefer === "remote") await pull(name, data);
    else out.conflicts.push(name);
  }

  const all = [...new Set([...here.keys(), ...there.keys()])];
  // A job comes after its files, so nobody sees a job whose files are not there yet.
  const isJob = (n: string) => /^[^/]+\/job\.json$/.test(n);
  try {
    for (const group of [all.filter((n) => !isJob(n)), all.filter(isJob)]) {
      const waiting = group.values();
      const work = await Promise.allSettled(
        Array.from({ length: 8 }, async () => {
          for (const name of waiting) await one(name);
        }),
      );
      const failed = work.find((w) => w.status === "rejected");
      if (failed) throw failed.reason;
    }
  } finally {
    await put(memory, JSON.stringify(known));
  }
  await later?.(folders([...there].map(([name, version]) => ({ name, version }))));
  for (const list of [out.pulled, out.pushed, out.conflicts]) list.sort();
  return out;
}
