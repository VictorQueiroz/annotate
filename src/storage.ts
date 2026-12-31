// A place that holds files. A folder on this computer, S3, Google Drive, Git LFS and a module of your own are all the same
// to the rest of annotate: each implements `Storage`, and nothing else asks which one it has.
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface Info {
  /** Any text that changes when the content changes, such as an ETag. */
  version: string;
  size: number;
}
/** All files of one folder. */
export interface Folder {
  /** The path from the storage's root, with "/" between the parts. */
  dir: string;
  files: { name: string; version: string }[];
}
/** The bytes from `from` up to `to`, without the one at `to`. */
export interface Part {
  from: number;
  to: number;
}
export interface Storage {
  /** Every folder that has files, once. */
  list(): AsyncIterable<Folder>;
  /** Undefined when there is no such file. */
  stat(name: string): Promise<Info | undefined>;
  read(name: string, part?: Part): Promise<Uint8Array>;
  /** Creates or replaces a file at once, so nobody reads half of it. Returns its new version. */
  write(name: string, data: Uint8Array): Promise<string>;
}

export const split = (name: string) => {
  const cut = name.lastIndexOf("/");
  return { dir: name.slice(0, Math.max(cut, 0)), name: name.slice(cut + 1) };
};
/** Puts files with whole paths into their folders. */
export function* folders(files: Iterable<{ name: string; version: string }>): Generator<Folder> {
  const by = new Map<string, Folder>();
  for (const f of files) {
    const { dir, name } = split(f.name),
      known = by.get(dir);
    if (known) known.files.push({ name, version: f.version });
    else by.set(dir, { dir, files: [{ name, version: f.version }] });
  }
  yield* by.values();
}

export interface Pointer {
  oid: string;
  size: number;
}
/** Reads a Git LFS pointer, or returns undefined for any other text. */
export function parsePointer(text: string): Pointer | undefined {
  if (!text.startsWith("version https://git-lfs.github.com/spec/v1\n")) return;
  const oid = /^oid sha256:([0-9a-f]{64})$/m.exec(text)?.[1],
    size = /^size (\d+)$/m.exec(text)?.[1];
  return oid && size ? { oid, size: +size } : undefined;
}
/** The pointer in a file. Pointers are always smaller than 1024 bytes. */
export const pointerIn = async (s: Storage, name: string, size: number) =>
  size > 100 && size < 1024 ? parsePointer(Buffer.from(await s.read(name)).toString()) : undefined;

/** The same hash as `hashOf` gives for the file. */
export const hash = (data: Uint8Array) =>
  (data.length < 1024 && parsePointer(Buffer.from(data).toString())?.oid) ||
  createHash("sha256").update(data).digest("hex");
const hashes = new WeakMap<Storage, Map<string, { version: string; hash: string }>>();
const PIECE = 4 << 20;
/**
 * The hash of a file's content. It is computed again only when the version changes. A Git LFS pointer has the hash of the
 * file it stands for, so downloading that file changes nothing.
 */
export async function hashOf(s: Storage, name: string): Promise<string> {
  let known = hashes.get(s);
  if (!known) hashes.set(s, (known = new Map<string, { version: string; hash: string }>()));
  for (let attempt = 0; ; attempt++) {
    const info = await s.stat(name);
    if (!info) throw new Error(`${name} is missing`);
    const old = known.get(name);
    if (old?.version === info.version) return old.hash;
    let hash = (await pointerIn(s, name, info.size))?.oid;
    if (!hash) {
      const sum = createHash("sha256");
      for (let from = 0; from < info.size; from += PIECE)
        sum.update(await s.read(name, { from, to: Math.min(from + PIECE, info.size) }));
      hash = sum.digest("hex");
    }
    // Somebody may have written to it in the meantime. Then this is the hash of no version at all.
    if ((await s.stat(name))?.version === info.version) {
      known.set(name, { version: info.version, hash });
      return hash;
    }
    if (attempt === 4) throw new Error(`${name} is being written right now`);
  }
}

/** What a module has to offer. The rest of a `Storage` is made from it, unless the module has it too. */
export interface Remote extends Partial<Pick<Storage, "stat">> {
  /** Every file, by its path from the root. */
  list(): Promise<{ name: string; version: string }[]>;
  read(name: string, part?: Part): Promise<Uint8Array>;
  write(name: string, data: Uint8Array): Promise<string>;
}
export function fromModule(m: Remote): Storage {
  const list = () => m.list();
  return {
    async *list() {
      yield* folders(await list());
    },
    async stat(name) {
      if (m.stat) return m.stat(name);
      const version = (await list()).find((f) => f.name === name)?.version;
      return version === undefined ? undefined : { version, size: (await m.read(name)).length };
    },
    // A module that knows nothing of parts gives the whole file.
    async read(name, part) {
      const data = await m.read(name, part);
      return part && data.length > part.to - part.from ? data.subarray(part.from, part.to) : data;
    },
    write: (name, data) => m.write(name, data),
  };
}

const MODULE = /\.[cm]?[jt]s$/;
/** Whether an address names a storage elsewhere. Anything else is a path on this computer. */
export const isElsewhere = (address: string) => /^(s3|drive):\/\//.test(address) || MODULE.test(address);
/**
 * Opens a storage by its address: s3://, drive://, a path, or the path of a module whose default export is a `Remote` or
 * a function that returns one. Paths start at `base`. "folder:" may stand before a path.
 */
export async function openStorage(address: string, base = process.cwd()): Promise<Storage> {
  if (address.startsWith("s3://")) return (await import("./s3.ts")).s3(new URL(address));
  if (address.startsWith("drive://")) return (await import("./drive.ts")).drive(new URL(address));
  if (/^\w+:\/\//.test(address))
    throw new Error(`unknown storage "${address}". Use s3://, drive://, folder: or the path of a module`);
  if (!MODULE.test(address))
    return (await import("./disk.ts")).disk(resolve(base, address.replace(/^folder:/, "")), true);
  // The Mac app may not run code that did not come with it.
  if (process.env.ANNOTATE_APP) throw new Error("the app cannot open a storage that is a module");
  // Looking into a folder that came from elsewhere must not run its code, and an agent looks without asking.
  if (process.env.ANNOTATE_MCP)
    throw new Error("a storage that is a module runs code, so it is only opened from the command line");
  const { default: made } = (await import(pathToFileURL(resolve(base, address)).href)) as {
    default: Remote | (() => Promise<Remote>);
  };
  const remote = typeof made === "function" ? await made() : made;
  for (const part of ["list", "read", "write"] as const)
    if (typeof remote?.[part] !== "function") throw new Error(`${address} has no ${part}()`);
  return fromModule(remote);
}

/** Sends a request again after a network error or when the service is busy. */
export async function request(what: string, make: () => Promise<Request>): Promise<Response> {
  const r = await ask(what, make);
  if (r) return r;
  throw new Error(`${what}: 404`);
}
/** The same, but returns undefined when the service has no such thing. */
export async function ask(what: string, make: () => Promise<Request>): Promise<Response | undefined> {
  for (let attempt = 0; ; attempt++) {
    let why: string, busy: boolean;
    try {
      const r = await fetch(await make(), { signal: AbortSignal.timeout(300_000) });
      if (r.ok) return r;
      if (r.status === 404) return;
      const text = await r.text();
      why = `${r.status} ${text.slice(0, 300)}`;
      busy = r.status === 429 || r.status >= 500 || (r.status === 403 && /rateLimitExceeded/i.test(text));
    } catch (e) {
      const { message, cause } = e as Error;
      why = cause instanceof Error ? cause.message || message : message;
      busy = true;
    }
    if (!busy || attempt === 4) throw new Error(`${what}: ${why}`);
    await new Promise((done) => setTimeout(done, 200 * 2 ** attempt * (1 + Math.random())));
  }
}
export const range = (part?: Part): Record<string, string> =>
  part ? { range: `bytes=${part.from}-${part.to - 1}` } : {};
