// Fetches single files from Git LFS, over its HTTP API. Git and git-lfs do not have to be installed.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Pointer, Storage } from "./storage.ts";

const isLocal = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host);
/** The LFS address that belongs to a Git remote, as Git LFS itself works it out. */
export function lfsAddress(remote: string): string | undefined {
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/.exec(remote);
  let address: URL;
  try {
    address = new URL(scp ? `https://${scp[1]}/${scp[2]}` : remote.replace(/^ssh:/, "https:"));
  } catch {
    return;
  }
  if (address.protocol !== "https:" && address.protocol !== "http:") return;
  if (remote.startsWith("ssh:")) address.port = "";
  address.username = address.password = "";
  return `${address.href.replace(/\/+$/, "").replace(/\.git$/, "")}.git/info/lfs`;
}
/** Reads one value from a Git settings file. */
const value = (text: string, section: string, key: string) => {
  let inside = false;
  for (const line of text.split("\n")) {
    const head = /^\s*\[(.+?)\]/.exec(line);
    if (head) inside = head[1]!.replace(/\s+/g, " ").toLowerCase() === section;
    const found = inside && new RegExp(`^\\s*${key}\\s*=\\s*(.*?)\\s*$`, "i").exec(line);
    if (found) return found[1];
  }
};
export interface Lfs {
  address?: string;
  /** Where Git keeps the files it already downloaded. */
  cache?: string;
}
/** Looks for the repository around a folder. */
export async function findLfs(folder: string): Promise<Lfs> {
  const text = (path: string) => readFile(path, "utf8").catch(() => "");
  for (let at = folder; ; at = dirname(at)) {
    const settings = await text(join(at, ".git/config"));
    if (settings) {
      const own = await text(join(at, ".lfsconfig")),
        remote = value(settings, 'remote "origin"', "url");
      const address =
        value(settings, "lfs", "url") ??
        value(settings, 'remote "origin"', "lfsurl") ??
        value(own, "lfs", "url") ??
        (remote && lfsAddress(remote));
      return { address, cache: join(at, ".git/lfs/objects") };
    }
    if (dirname(at) === at) return {};
  }
}

/** Asks Git for the sign-in it already has. It never opens a prompt. */
const gitSignIn = (address: URL) =>
  new Promise<string | undefined>((done) => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "true", GCM_INTERACTIVE: "never" };
    const git = execFile("git", ["credential", "fill"], { env, timeout: 10_000 }, (e, out) => {
      const get = (key: string) => new RegExp(`^${key}=(.*)$`, "m").exec(out)?.[1];
      const [user, password] = [get("username"), get("password")];
      done(e || !password ? undefined : `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`);
    });
    git.stdin?.on("error", () => {});
    git.stdin?.end(
      `protocol=${address.protocol.slice(0, -1)}\nhost=${address.host}\npath=${address.pathname.slice(1)}\n\n`,
    );
  });
export interface LfsSignIn {
  /** A personal access token. */
  token?: string;
  /** Do not ask Git. */
  alone?: boolean;
}

/** The name of a file in Git LFS, which knows files only by their content. */
export const lfsName = (p: Pointer) => `${p.oid}/${p.size}`;

/** Git LFS as a storage that can only be read. Every file is checked against its hash. */
export function lfs({ address, cache }: Lfs, signIn: LfsSignIn = {}): Storage {
  let authorization = signIn.token && `Basic ${Buffer.from(`x-access-token:${signIn.token}`).toString("base64")}`;
  type Reply = Pointer & {
    actions?: { download?: { href: string; header?: Record<string, string> } };
    error?: { message: string };
  };
  async function batch(objects: Pointer[]): Promise<Reply[]> {
    if (!address) throw new Error('no Git LFS address found. Set "lfs" in the settings');
    const base = new URL(address);
    if (base.protocol !== "https:" && !isLocal(base.hostname)) throw new Error("the Git LFS address must use https");
    const ask = () =>
      fetch(`${base.href.replace(/\/+$/, "")}/objects/batch`, {
        method: "POST",
        headers: {
          accept: "application/vnd.git-lfs+json",
          "content-type": "application/vnd.git-lfs+json",
          ...(authorization && { authorization }),
        },
        body: JSON.stringify({ operation: "download", transfers: ["basic"], objects, hash_algo: "sha256" }),
      });
    let r = await ask();
    // GitHub answers 404 for a private repository when nobody is signed in.
    if ([401, 403, 404].includes(r.status) && !authorization && !signIn.alone) {
      authorization = await gitSignIn(base);
      if (authorization) r = await ask();
    }
    if ([401, 403, 404].includes(r.status))
      throw new Error("Git LFS refused the sign-in. It needs an access token that can read this repository");
    if (!r.ok) throw new Error(`Git LFS answered ${r.status}`);
    return ((await r.json()) as { objects: Reply[] }).objects;
  }
  // Files that are asked for at the same moment are looked up with one request.
  let waiting: Pointer[] = [],
    asked: Promise<Reply[]> | undefined;
  function find(p: Pointer): Promise<Reply[]> {
    waiting.push(p);
    return (asked ??= new Promise<void>((done) => setTimeout(done, 5)).then(() => {
      const all = waiting;
      waiting = [];
      asked = undefined;
      return batch(all);
    }));
  }
  const parse = (name: string): Pointer => {
    const [oid, size] = name.split("/");
    return { oid: oid!, size: Number(size) };
  };
  return {
    async *list() {},
    stat: async (name) => ({ version: parse(name).oid, size: parse(name).size }),
    async read(name, part) {
      const p = parse(name),
        kept = cache && join(cache, p.oid.slice(0, 2), p.oid.slice(2, 4), p.oid);
      let data: Uint8Array | undefined = kept ? await readFile(kept).catch(() => undefined) : undefined;
      if (!data) {
        const o = (await find(p)).find((x) => x.oid === p.oid),
          at = o?.actions?.download;
        if (!at) throw new Error(`Git LFS has no file ${p.oid.slice(0, 12)}: ${o?.error?.message ?? "no address"}`);
        const r = await fetch(at.href, { headers: at.header });
        if (!r.ok) throw new Error(`Git LFS download answered ${r.status}`);
        data = new Uint8Array(await r.arrayBuffer());
      }
      if (data.length !== p.size || createHash("sha256").update(data).digest("hex") !== p.oid)
        throw new Error(`Git LFS sent a damaged file for ${p.oid.slice(0, 12)}`);
      return part ? data.subarray(part.from, part.to) : data;
    },
    write: () => Promise.reject(new Error("files cannot be added to Git LFS here")),
  };
}
