import { required } from "./required.ts";
import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Folder, Info, Storage } from "./storage.ts";
import { JOB_ID, safePath } from "./validate.ts";

/** Writes a whole file at once, so nobody reads half of it. */
export async function put(path: string, data: string | Uint8Array, mode?: number) {
  await mkdir(dirname(path), { recursive: true });
  const part = join(dirname(path), `.${randomBytes(6).toString("hex")}.part`);
  try {
    await writeFile(part, data, { mode });
    await rename(part, path);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
}
const SMALL = 64 << 10;

/**
 * A folder on this computer, or one that Google Drive, Dropbox or a network disk keeps in step. Only what can belong to a
 * job is listed: hidden files and links are left out. With `make`, a folder that does not exist yet is created.
 */
export function disk(path: string, make = false): Storage {
  const at = (name: string) => join(path, name);
  // The last part changes with every write, also when a program sets the time of the file back.
  const info = async (name: string): Promise<Info | undefined> => {
    const s = await stat(at(name)).catch((e) => {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" && (e as NodeJS.ErrnoException).code !== "ENOTDIR") throw e;
    });
    return s?.isFile() ? { version: `${s.size}:${s.mtimeMs}:${s.ctimeMs}`, size: s.size } : undefined;
  };
  // A folder can go away while its parent is read. Any other failure must not look like an empty folder.
  const entries = (dir: string) =>
    readdir(at(dir), { withFileTypes: true }).catch((e) => {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      return [];
    });
  async function* walk(dir: string): AsyncGenerator<Folder> {
    const inside = (await entries(dir)).filter((f) => safePath(f.name)),
      names = inside.filter((f) => f.isFile()).map((f) => f.name),
      files: Folder["files"] = [];
    for (let from = 0; from < names.length; from += 500)
      await Promise.all(
        names.slice(from, from + 500).map(async (name) => {
          const found = await info(`${dir}/${name}`);
          if (found) files.push({ name, version: found.version });
        }),
      );
    if (files.length) yield { dir, files };
    for (const f of inside) if (f.isDirectory()) yield* walk(`${dir}/${f.name}`);
  }
  return {
    async *list() {
      if (make) await mkdir(path, { recursive: true });
      for (const d of await readdir(path, { withFileTypes: true }))
        if (d.isDirectory() && JOB_ID.test(d.name)) yield* walk(d.name);
    },
    stat: info,
    async read(name, part) {
      // Reading many small files one after the other is several times faster than through a queue.
      const file = openSync(at(name), "r");
      try {
        const { size } = fstatSync(file),
          from = part?.from ?? 0,
          long = Math.max(0, Math.min(part?.to ?? size, size) - from);
        if (long <= SMALL) {
          const data = Buffer.alloc(long);
          return data.subarray(0, readSync(file, data, 0, long, from));
        }
      } finally {
        closeSync(file);
      }
      if (!part) return readFile(at(name));
      const large = await open(at(name));
      try {
        const data = Buffer.alloc(part.to - part.from);
        let got = 0;
        while (got < data.length) {
          const { bytesRead } = await large.read(data, got, data.length - got, part.from + got);
          if (!bytesRead) break;
          got += bytesRead;
        }
        return data.subarray(0, got);
      } finally {
        await large.close();
      }
    },
    async write(name, data) {
      await put(at(name), data);
      return required(await info(name)).version;
    },
  };
}
