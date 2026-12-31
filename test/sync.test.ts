import { required } from "../src/required.ts";
// The same story for every storage. S3 and Drive are small servers here that speak just enough of each protocol.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { suite } from "./suite.ts";
import { disk } from "../src/disk.ts";
import { hash, hashOf, openStorage, type Storage } from "../src/storage.ts";
import { sync } from "../src/sync.ts";

const top = mkdtempSync(join(tmpdir(), "annotate-sync-"));
const closing: (() => void)[] = [];
const { test, finish } = suite();
after(() => {
  closing.forEach((c) => c());
  rmSync(top, { recursive: true });
});
async function listen(answer: (r: IncomingMessage, body: Buffer, w: ServerResponse) => void) {
  const server = createServer((r, w) => {
    r.toArray()
      .then((parts) => answer(r, Buffer.concat(parts as Buffer[]), w))
      .catch((e: Error) => w.destroy(e));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closing.push(() => (server.closeAllConnections(), server.close()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const send = (r: IncomingMessage, w: ServerResponse, data: Buffer) => {
  const [, from, to] = r.headers.range?.match(/^bytes=(\d+)-(\d+)$/) ?? [];
  w.writeHead(from ? 206 : 200).end(from ? data.subarray(+from, +to + 1) : data);
};
const md5 = (b: Buffer) => createHash("md5").update(b).digest("hex");

/** What every storage has to do, whatever is behind it. */
async function contract(s: Storage) {
  const name = "c/media/ü (1).bin",
    data = Buffer.from("0123456789");
  assert.equal(await s.stat(name), undefined);
  const version = await s.write(name, data);
  const listed: string[] = [];
  for await (const { dir, files } of s.list())
    for (const f of files) if (`${dir}/${f.name}` === name) listed.push(f.version);
  assert.deepEqual(listed, [version], "the list and a write agree on the version");
  assert.deepEqual(await s.stat(name), { version, size: 10 });
  assert.equal(Buffer.from(await s.read(name)).toString(), "0123456789");
  assert.equal(Buffer.from(await s.read(name, { from: 2, to: 5 })).toString(), "234");
  assert.equal(await hashOf(s, name), hash(data));
  assert.notEqual(await s.write(name, Buffer.from("9876543210")), version);
  assert.equal(await hashOf(s, name), hash(Buffer.from("9876543210")), "the hash follows the content");
}

async function story(kind: string, remote: Storage) {
  await contract(remote);
  const extra = "c/media/ü (1).bin";
  const at = (side: string, name: string) => join(top, kind, side, name);
  const write = (side: string, name: string, text: string) => {
    mkdirSync(dirname(at(side, name)), { recursive: true });
    writeFileSync(at(side, name), text);
  };
  const read = (side: string, name: string) => readFileSync(at(side, name), "utf8");
  const go = (side: string, prefer?: "local" | "remote") =>
    sync(disk(join(top, kind, side), true), remote, join(top, kind, `${side}.json`), prefer);
  const odd = "j/media/a & b+c (1) é.txt";

  write("one", "j/job.json", "first");
  write("one", odd, "file");
  write("one", "j/annotations/1-a.json", "a");
  write("one", "j/.secret", "stays here");
  write("one", "loose.json", "stays here");
  const start = await go("one");
  assert.deepEqual([start.pulled, start.pushed], [[extra], ["j/annotations/1-a.json", "j/job.json", odd]]);
  assert.deepEqual(await go("one"), { pulled: [], pushed: [], conflicts: [] }, "nothing is sent twice");

  write("two", "j/annotations/2-b.json", "b");
  const second = await go("two");
  assert.deepEqual([second.pulled.length, second.pushed], [4, ["j/annotations/2-b.json"]]);
  assert.equal(read("two", odd), "file");
  assert.deepEqual((await go("one")).pulled, ["j/annotations/2-b.json"]);

  // One side changed.
  write("two", "j/job.json", "second!");
  assert.deepEqual((await go("two")).pushed, ["j/job.json"]);
  assert.deepEqual((await go("one")).pulled, ["j/job.json"]);
  assert.equal(read("one", "j/job.json"), "second!");

  // Both sides changed.
  write("one", "j/job.json", "from one");
  write("two", "j/job.json", "from two!");
  await go("one");
  assert.deepEqual(await go("two"), { pulled: [], pushed: [], conflicts: ["j/job.json"] });
  assert.equal(read("two", "j/job.json"), "from two!");
  assert.deepEqual((await go("two", "remote")).pulled, ["j/job.json"]);
  assert.equal(read("two", "j/job.json"), "from one");
  write("one", "j/job.json", "one again");
  write("two", "j/job.json", "two again!");
  await go("one");
  assert.deepEqual((await go("two", "local")).pushed, ["j/job.json"]);
  await go("one");
  assert.equal(read("one", "j/job.json"), "two again!");
}

test("folder", async () => story("folder", await openStorage("folder:shared", join(top, "folder"))));

test("a file from Git LFS never replaces its pointer", async () => {
  const picture = "a large picture",
    oid = createHash("sha256").update(picture).digest("hex"),
    pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize 15\n`,
    [far, near] = [join(top, "lfs-far/j/media"), join(top, "lfs-near/j/media")];
  mkdirSync(far, { recursive: true });
  writeFileSync(join(far, "1.png"), pointer);
  const go = async () =>
    sync(disk(join(top, "lfs-near"), true), await openStorage("folder:lfs-far", top), join(top, "lfs.json"));
  assert.deepEqual((await go()).pulled, ["j/media/1.png"]);
  writeFileSync(join(near, "1.png"), picture);
  assert.deepEqual(await go(), { pulled: [], pushed: [], conflicts: [] });
  assert.equal(readFileSync(join(far, "1.png"), "utf8"), pointer);
});

test("a module", async () => {
  const file = join(top, "remote.mjs");
  writeFileSync(
    file,
    `const files = new Map();
export default () => ({
  list: async () => [...files].map(([name, { version }]) => ({ name, version })),
  read: async (name) => files.get(name).data,
  write: async (name, data) => (files.set(name, { data, version: String(Math.random()) }), files.get(name).version),
});`,
  );
  await story("module", await openStorage("./remote.mjs", top));
  await assert.rejects(openStorage("ftp://x"), /unknown storage/);
});

test("S3", async () => {
  const files = new Map<string, Buffer>();
  let calls = 0;
  const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/\(/g, "&#40;").replace(/\)/g, "&#x29;");
  const at = await listen((r, body, w) => {
    if (++calls % 7 === 0) {
      w.writeHead(503).end("busy");
      return;
    }
    assert.match(required(r.headers.authorization), /^AWS4-HMAC-SHA256 Credential=id\/\d+\/moon-1\/s3\/aws4_request/);
    const url = new URL(required(r.url), "http://x"),
      key = decodeURIComponent(url.pathname).replace("/bucket/", "");
    if (url.searchParams.has("list-type")) {
      const prefix = required(url.searchParams.get("prefix")),
        from = Number(url.searchParams.get("continuation-token") ?? 0),
        all = [...files].filter(([k]) => k.startsWith(prefix));
      const page = all.slice(from, from + 2).map(([k, v]) => {
        return `<Contents><Key>${escape(k)}</Key><ETag>&quot;${md5(v)}&quot;</ETag></Contents>`;
      });
      const more = from + 2 < all.length;
      {
        w.end(
          `<R><IsTruncated>${more}</IsTruncated>${page.join("")}${more ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ""}</R>`,
        );
        return;
      }
    }
    if (r.method === "PUT") {
      (files.set(key, body), w.setHeader("etag", `"${md5(body)}"`).end());
      return;
    }
    const found = files.get(key);
    if (!found) {
      w.writeHead(404).end();
      return;
    }
    if (r.method === "HEAD") {
      w.writeHead(200, { etag: `"${md5(found)}"`, "content-length": found.length }).end();
      return;
    }
    send(r, w, found);
  });
  Object.assign(process.env, { AWS_ACCESS_KEY_ID: "id", AWS_SECRET_ACCESS_KEY: "secret" });
  files.set("other/job.json", Buffer.from("not ours"));
  files.set("some/where/j/../../../evil.json", Buffer.from("must not be written"));
  await story("s3", await openStorage(`s3://bucket/some/where?region=moon-1&endpoint=${at}`));
  assert.ok(files.has("some/where/j/job.json"));
});

test("Google Drive", async () => {
  type Entry = { id: string; name: string; parent: string; mimeType: string; data?: Buffer };
  const files = new Map<string, Entry>();
  let next = 0,
    signIns = 0;
  const shown = (f: Entry) => ({ ...f, data: undefined, md5Checksum: f.data && md5(f.data) });
  const at: string = await listen((r, body, w) => {
    const url = new URL(required(r.url), "http://x"),
      id = required(url.pathname.split("/").at(-1)),
      reply = (o: object) => {
        w.end(JSON.stringify(o));
      };
    if (url.pathname === "/token") {
      signIns++;
      const form = new URLSearchParams(String(body));
      assert.ok(form.get("refresh_token") === "again" || form.get("assertion")?.split(".").length === 3);
      return reply({ access_token: "t", expires_in: 3600 });
    }
    assert.equal(r.headers.authorization, "Bearer t");
    if (url.pathname === "/session") {
      const f = required(files.get(required(url.searchParams.get("id"))));
      f.data = body;
      return reply(shown(f));
    }
    if (r.method === "PATCH") {
      w.setHeader("location", `${at}/session?id=${id}`).end();
      return;
    }
    if (r.method === "POST") {
      const about = JSON.parse(String(body)) as { name: string; parents: string[]; mimeType: string },
        made = { id: `f${next++}`, name: about.name, parent: about.parents[0], mimeType: about.mimeType ?? "x" };
      files.set(made.id, made);
      return url.pathname.startsWith("/upload")
        ? w.setHeader("location", `${at}/session?id=${made.id}`).end()
        : reply(made);
    }
    if (url.searchParams.get("alt") === "media") return send(r, w, required(required(files.get(id)).data));
    if (files.has(id))
      return reply({
        ...shown(required(files.get(id))),
        size: String(required(required(files.get(id)).data).length),
      });
    const parent = required(required(url.searchParams.get("q")).match(/^'(.+)' in parents/))[1],
      from = Number(url.searchParams.get("pageToken") ?? 0),
      all = [...files.values()].filter((f) => f.parent === parent);
    reply({
      files: all.slice(from, from + 2).map(shown),
      ...(from + 2 < all.length && { nextPageToken: `${from + 2}` }),
    });
  });
  process.env.GOOGLE_DRIVE_ENDPOINT = at;
  process.env.GOOGLE_APPLICATION_CREDENTIALS = join(top, "google.json");
  const sign = (o: object) =>
    writeFileSync(join(top, "google.json"), JSON.stringify({ ...o, token_uri: `${at}/token` }));

  sign({ type: "authorized_user", client_id: "c", client_secret: "s", refresh_token: "again" });
  await story("drive", await openStorage("drive://Root_ID-1"));
  assert.equal(signIns, 1, "a sign-in is used again");
  assert.equal([...files.values()].filter((f) => f.name === "annotations").length, 1, "folders are not made twice");

  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const private_key = privateKey.export({ type: "pkcs8", format: "pem" });
  sign({ type: "service_account", client_email: "x@y", private_key });
  let count = 0;
  for await (const { files } of (await openStorage("drive://Root_ID-1")).list()) count += files.length;
  assert.equal(count, 5);
});

await finish();
