import { required } from "./required.ts";
// Offers the backend over HTTP, to the web page, the Mac app and scripts. API.md describes it.
import { execFileSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Event } from "./api.ts";
import { Refused, type Backend } from "./backend.ts";
import { put } from "./disk.ts";
import type { Scope } from "./store.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".heic": "image/heic",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};
const addresses = () => Object.values(networkInterfaces()).flatMap((n) => n ?? []);
/** The largest image or recording a person can add. */
const LARGEST = 200 << 20;
const PIECE = 1 << 20;
/** The name of this computer in the local network. */
function networkName() {
  if (process.platform === "darwin")
    try {
      return `${execFileSync("scutil", ["--get", "LocalHostName"], { encoding: "utf8" }).trim()}.local`;
    } catch {}
  return addresses().find((a) => a.family === "IPv4" && !a.internal)?.address ?? "localhost";
}
/** The key stays the same after a restart, so the phone stays signed in. */
async function readKey(home: string) {
  const file = join(home, "key");
  const old = await readFile(file, "utf8").catch(() => "");
  if (/^[0-9a-f]{24}$/.test(old)) return old;
  const made = randomBytes(12).toString("hex");
  await put(file, made, 0o600);
  return made;
}
export interface ServeOptions {
  /** Where the key is kept. */
  home: string;
  /** 0 takes any free one. */
  port: number;
  /** Another name people may use to reach this computer. */
  host?: string;
  /** Accept only this computer. */
  local?: boolean;
  log: (text: string) => void;
}
const drained = (response: ServerResponse) =>
  new Promise<void>((done) => {
    const go = () => (response.off("drain", go), response.off("close", go), done());
    response.on("drain", go).on("close", go);
  });
/** Starts the API and the page. */
export async function serve(backend: Backend, o: ServeOptions) {
  const key = await readKey(o.home),
    name = (o.local ? "localhost" : (o.host ?? networkName())).toLowerCase();
  let port = o.port;

  const same = (given: string | null | undefined) =>
    !!given && given.length === key.length && timingSafeEqual(Buffer.from(given), Buffer.from(key));
  const signedIn = (r: IncomingMessage) =>
    same(r.headers.cookie?.match(/(?:^|; )annotate=([0-9a-f]+)/)?.[1]) ||
    same(r.headers.authorization?.match(/^Bearer ([0-9a-f]+)$/)?.[1]);
  // Other names are refused, so a web page elsewhere cannot reach this server through its own name.
  const known = (host = "") =>
    [name, "localhost", ...addresses().map((a) => a.address)].some((h) => host.toLowerCase() === `${h}:${port}`);

  const root = fileURLToPath(new URL("page/", import.meta.url)),
    page = new Map<string, Buffer>();
  for (const f of await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []))
    if (f.isFile()) {
      const path = join(f.parentPath, f.name);
      page.set("/" + path.slice(root.length), await readFile(path));
    }
  if (!page.has("/index.html")) throw new Error("the page is not built. Run `npm run build` in the annotate package");

  /** Sends a file of a job. Safari plays audio and video only when it can ask for parts. */
  async function file(request: IncomingMessage, response: ServerResponse, name: string) {
    const info = await backend.files.stat(name);
    if (!info) throw Object.assign(new Error(name), { code: "ENOENT" });
    const { size } = info,
      range = request.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
    let from = 0,
      to = size;
    if (range && (range[1] || range[2])) {
      from = range[1] ? +range[1] : Math.max(0, size - +range[2]);
      if (range[1] && range[2]) to = Math.min(to, +range[2] + 1);
      if (from >= to) {
        response.writeHead(416, { "content-range": `bytes */${size}` }).end();
        return;
      }
    }
    response.writeHead(range ? 206 : 200, {
      "content-type": TYPES[extname(name).toLowerCase()] ?? "application/octet-stream",
      "content-length": to - from,
      "accept-ranges": "bytes",
      "cache-control": "private, no-cache",
      "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      ...(range && { "content-range": `bytes ${from}-${to - 1}/${size}` }),
    });
    for (let at = from; request.method !== "HEAD" && at < to && !response.destroyed; at += PIECE) {
      const data = await backend.files.read(name, { from: at, to: Math.min(at + PIECE, to) });
      // It became shorter meanwhile. Ending here would look like a whole file.
      if (data.length !== Math.min(PIECE, to - at)) {
        response.destroy();
        return;
      }
      if (!response.write(data)) await drained(response);
    }
    response.end();
  }

  /** Sends the sound of a video. 204 means that it has none, and 415 that it cannot be taken out here. */
  async function sound(response: ServerResponse, name: string) {
    const found = await backend.sound(name);
    if (!found) {
      response.writeHead(found === null ? 204 : 415, { "cache-control": "no-store" }).end();
      return;
    }
    response.writeHead(200, {
      "content-type": "audio/mp4",
      "content-length": found.size,
      "cache-control": "no-store",
      "content-security-policy": "sandbox; default-src 'none'",
    });
    for await (const data of found.bytes) {
      if (response.destroyed) return;
      if (!response.write(data)) await drained(response);
    }
    response.end();
  }

  /** Tells a client about every change. A sign of life every 5 seconds shows that the line still works. */
  function events(response: ServerResponse) {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    const send = (e: Event | { type: "alive" }) => response.write(`data: ${JSON.stringify(e)}\n\n`);
    send({ type: "changed", revision: backend.store.revision });
    const end = backend.listen(send),
      alive = setInterval(() => send({ type: "alive" }), 5000);
    clients++;
    response.on("close", () => {
      clients--;
      clearInterval(alive);
      end();
    });
    quietly();
    step().catch(o.log);
  }
  async function bytes(request: IncomingMessage, most: number) {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of request as AsyncIterable<Buffer>) {
      if ((size += part.length) > most) throw new Refused(`more than ${most >> 20} MB cannot be sent at once`);
      parts.push(part);
    }
    return Buffer.concat(parts);
  }
  async function body(request: IncomingMessage): Promise<unknown> {
    const text = (await bytes(request, 16 << 20)).toString();
    try {
      return JSON.parse(text || "{}");
    } catch {
      throw new Refused("the request is not JSON");
    }
  }
  /** Answers one request to the API. Undefined means that there is no such address. */
  async function api(method: string, parts: string[], q: URLSearchParams, request: IncomingMessage): Promise<unknown> {
    const [what, job, list, id, more] = parts,
      at = `${method} ${[what, job && "job", list, id && "id", more].filter(Boolean).join("/")}`;
    const audit = q.get("audit") || undefined,
      number = (key: string, or: number, most: number) => {
        const n = Number(q.get(key) ?? or);
        if (!Number.isInteger(n) || n < 0) throw new Refused(`${key} must be a whole number`);
        return Math.min(n, most);
      };
    if (at === "GET overview") return backend.overview();
    if (at === "POST annotations") {
      const saved = await backend.save((await body(request)) as Parameters<typeof backend.save>[0]);
      if (!backend.later) step().catch(o.log);
      return saved;
    }
    if (at === "POST refresh") {
      await step();
      await backend.refresh(false);
      return backend.overview();
    }
    if (!job) return;
    if (at === "GET jobs/job/tasks") {
      const show = q.get("show") ?? "all";
      if (!["all", "open", "annotated", "changed", "disabled"].includes(show))
        throw new Refused("show must be all, open, annotated, changed or disabled");
      const scope = {
        audit,
        show: show as Scope["show"],
        search: q.get("search") || undefined,
        category: q.get("category") ?? undefined,
      };
      return backend.page(job, scope, number("offset", 0, Infinity), number("limit", 100, 1000));
    }
    if (at === "GET jobs/job/first") return backend.first(job, audit, q.get("category") ?? undefined);
    if (at === "GET jobs/job/tasks/id")
      return backend.detail(job, id, { audit, ahead: number("ahead", 0, 20), download: q.has("download") });
    if (at === "GET jobs/job/tasks/id/history") return backend.history(job, id, backend.annotator);
    if (at === "POST jobs/job/files") return backend.attach(job, q.get("name") ?? "", await bytes(request, LARGEST));
    if (at === "GET jobs/job/prints/id") return { parts: (await backend.prints(job, id)) ?? null };
    if (at === "POST jobs/job/prints/id") return backend.print(job, id, await body(request));
    if (at === "POST jobs/job/download") {
      const { tasks } = (await body(request)) as { tasks: unknown };
      if (!Array.isArray(tasks) || tasks.length > 1000) throw new Refused("tasks must be a list of up to 1000 ids");
      return { files: await backend.download(job, tasks.map(String)) };
    }
    if (at === "POST jobs/job/label") {
      const { model, name, limit, download } = (await body(request)) as NonNullable<
        Parameters<typeof backend.label>[1]
      >;
      if (backend.labelling?.running) throw new Refused("a model is labelling already");
      // It can take hours, so the reply does not wait for it. The events tell how it goes.
      backend.label(job, { model, name, limit, download }).catch((e: Error) => o.log(`not labelled: ${e.message}`));
      return { started: true };
    }
    if (at === "DELETE jobs/job/label") return (backend.stopLabelling(), { stopped: true });
    if (at === "POST jobs/job/audits") {
      const { id, tasks } = await backend.audit(job, (await body(request)) as Parameters<typeof backend.audit>[1]);
      return { id, tasks };
    }
    if (at === "GET jobs/job/audits/id") return backend.report(job, id);
  }

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const reply = (status: number, value: unknown) =>
      response
        .writeHead(status, { "content-type": "application/json", "cache-control": "no-store" })
        .end(JSON.stringify(value));
    const stop = (status: number, text: string) =>
      request.url?.startsWith("/api/")
        ? reply(status, { error: text })
        : response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(text);
    try {
      response.setHeader("referrer-policy", "strict-origin-when-cross-origin");
      response.setHeader("x-frame-options", "DENY");
      response.setHeader("x-content-type-options", "nosniff");
      const { host, origin } = request.headers,
        method = request.method ?? "GET";
      if (!known(host)) return stop(403, "Unknown address.");
      const url = new URL(required(request.url), "http://x");
      if (url.pathname === "/" && same(url.searchParams.get("key"))) {
        response.writeHead(302, {
          location: "/",
          "cache-control": "no-store",
          "set-cookie": `annotate=${key}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000`,
        });
        return response.end();
      }
      if (!signedIn(request)) return stop(401, "Open the private link that `annotate serve` printed.");
      // Another web page must not change anything with this browser's sign-in.
      if (origin !== undefined && origin !== `http://${host}`) return stop(403, "Another page may not do this.");
      const parts = url.pathname.split("/").slice(1).map(decodeURIComponent);
      if (parts[0] === "api") {
        if (parts[1] !== "v2") return stop(404, "This version of the API does not exist.");
        const rest = parts.slice(2);
        if (rest[0] === "events" && method === "GET") return events(response);
        if (
          rest[0] === "jobs" &&
          rest[2] === "tasks" &&
          rest[4] === "media" &&
          (rest.length === 6 || (rest.length === 7 && rest[6] === "sound"))
        ) {
          const material = url.searchParams.get("material") ?? undefined,
            name = await backend.media(rest[1], rest[3], Number(rest[5]), material);
          if (name && rest[6]) return await sound(response, name);
          return name ? await file(request, response, name) : stop(404, "There is no such file.");
        }
        if (rest[0] === "jobs" && rest[2] === "files" && rest.length === 4 && method === "GET") {
          const name = await backend.attached(rest[1], `files/${rest[3]}`);
          return name ? await file(request, response, name) : stop(404, "There is no such file.");
        }
        const value = await api(method, rest, url.searchParams, request);
        return value === undefined ? stop(404, "There is no such address.") : reply(200, value);
      }
      const path = url.pathname === "/" ? "/index.html" : url.pathname,
        built = page.get(path);
      if (!built) return stop(404, "Not found.");
      response
        .writeHead(200, {
          "content-type": TYPES[extname(path)] ?? "application/octet-stream",
          "cache-control":
            path === "/index.html" || path === "/icon.svg" ? "no-cache" : "private, max-age=31536000, immutable",
        })
        .end(built);
    } catch (e) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const { code, message } = e as NodeJS.ErrnoException;
      if (e instanceof Refused) return stop(409, message);
      if (e instanceof URIError) return stop(400, "This address cannot be read.");
      if (code === "ENOENT") return stop(404, "The file is not here.");
      o.log(message);
      stop(500, message);
    }
  };
  const server = createServer((request, response) => {
    handle(request, response).catch((error: Error) => {
      o.log(error.message);
      response.destroy(error);
    });
  });
  server.requestTimeout = 0;

  let clients = 0,
    told = "";
  const quietly = () => {
    backend
      .refresh(false)
      .then(() => {
        const problems = [...backend.store.problems()].flatMap(([f, all]) => all.map((p) => `${f}: ${p}`)).join("\n");
        if (problems !== told && problems) o.log(problems);
        told = problems;
      })
      .catch((e: Error) => o.log(`could not read the folder: ${e.message}`));
  };

  let syncing: Promise<void> | undefined,
    again = false;
  /** Brings the folder and the remote in step. */
  async function step() {
    if (!backend.syncs) return;
    again = !!syncing;
    syncing ??= (async () => {
      do {
        again = false;
        await backend.sync().catch((e: Error) => o.log(`not synced, will try again: ${e.message}`));
      } while (again);
      syncing = undefined;
      quietly();
    })();
    await syncing;
  }

  // Listing a very large remote takes minutes, so the jobs that are here already do not wait for it.
  const first = step();
  if (!backend.later) await first;
  await backend.refresh(false);
  await new Promise<void>((done, fail) => {
    server.once("error", (e: NodeJS.ErrnoException) =>
      fail(e.code === "EADDRINUSE" ? new Error(`port ${o.port} is in use. Choose another with --port`) : e),
    );
    server.listen(o.port, o.local ? "localhost" : undefined, done);
  });
  port = (server.address() as AddressInfo).port;
  // A folder with a million files takes a while to look through, so it rests ten times as long as it worked.
  (async () => {
    for (let rest = 3000; ;) {
      await new Promise((done) => setTimeout(done, rest));
      if (!clients) continue;
      const start = Date.now();
      await backend.refresh(false).catch((e: Error) => o.log(`could not read the folder: ${e.message}`));
      rest = Math.max(3000, 10 * (Date.now() - start));
    }
  })().catch(o.log);
  // Only listing a very large remote costs a lot, and new annotations are sent at once then.
  setInterval(
    () => {
      step().catch(o.log);
    },
    backend.later ? 600_000 : 60_000,
  );
  return { url: `http://${name}:${port}/?key=${key}`, key, port, jobs: backend.store.jobs().length };
}
