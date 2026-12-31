import { AwsClient } from "aws4fetch";
import { ask, folders, range, request, type Storage } from "./storage.ts";

const need = (key: string) => {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set`);
  return value;
};

/** s3://bucket/prefix?region=…&endpoint=https://… works with AWS and everything that speaks its protocol. */
export function s3(url: URL): Storage {
  const region = url.searchParams.get("region") ?? process.env.AWS_REGION ?? "us-east-1",
    endpoint = (url.searchParams.get("endpoint") ?? `https://s3.${region}.amazonaws.com`).replace(/\/+$/, ""),
    prefix = decodeURIComponent(url.pathname).replace(/^\/+|\/+$/g, ""),
    root = prefix && `${prefix}/`,
    bucket = `${endpoint}/${url.hostname}`;
  const aws = new AwsClient({
    accessKeyId: need("AWS_ACCESS_KEY_ID"),
    secretAccessKey: need("AWS_SECRET_ACCESS_KEY"),
    sessionToken: process.env.AWS_SESSION_TOKEN,
    service: "s3",
    region,
  });
  const at = (name: string) => `${bucket}/${(root + name).split("/").map(encodeURIComponent).join("/")}`;
  const plain = (xml: string) =>
    xml.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (_: string, hex: string, dec: string, word: string) =>
      word
        ? ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[word]
        : String.fromCodePoint(hex ? parseInt(hex, 16) : +dec),
    );
  const tag = (xml: string, name: string) => plain(xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1] ?? "");
  return {
    async *list() {
      const found: { name: string; version: string }[] = [];
      let more = "";
      do {
        const query = new URLSearchParams({ "list-type": "2", prefix: root });
        if (more) query.set("continuation-token", more);
        const xml = await (await request("S3 list", () => aws.sign(`${bucket}?${query}`))).text();
        for (const [, file] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g))
          found.push({ name: tag(file, "Key").slice(root.length), version: tag(file, "ETag") });
        more = tag(xml, "IsTruncated") === "true" ? tag(xml, "NextContinuationToken") : "";
      } while (more);
      yield* folders(found);
    },
    async stat(name) {
      const r = await ask(`S3 stat ${name}`, () => aws.sign(at(name), { method: "HEAD" }));
      return r && { version: r.headers.get("etag") ?? "", size: Number(r.headers.get("content-length")) };
    },
    read: async (name, part) =>
      new Uint8Array(
        await (await request(`S3 read ${name}`, () => aws.sign(at(name), { headers: range(part) }))).arrayBuffer(),
      ),
    async write(name, data) {
      const body = data as Uint8Array<ArrayBuffer>;
      const r = await request(`S3 write ${name}`, () => aws.sign(at(name), { method: "PUT", body }));
      return r.headers.get("etag") ?? "";
    },
  };
}
