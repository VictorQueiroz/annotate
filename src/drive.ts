import { required } from "./required.ts";
import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { folders as grouped, range, request, type Storage } from "./storage.ts";

/** Signs in with a Google credentials file: a person's (`authorized_user`) or a service account's. */
function google() {
  const file =
    process.env.GOOGLE_APPLICATION_CREDENTIALS ??
    join(homedir(), ".config/gcloud/application_default_credentials.json");
  let token = "",
    until = 0,
    asking: Promise<void> | undefined;
  async function ask() {
    const c = JSON.parse(
      await readFile(file, "utf8").catch(() => {
        throw new Error(`no Google credentials at ${file}. Set GOOGLE_APPLICATION_CREDENTIALS`);
      }),
    ) as { token_uri?: string } & (
      | { type: "service_account"; client_email: string; private_key: string }
      | { type: "authorized_user"; client_id: string; client_secret: string; refresh_token: string }
    );
    const now = Math.floor(Date.now() / 1000),
      server = c.token_uri ?? "https://oauth2.googleapis.com/token";
    let body: Record<string, string>;
    if (c.type === "service_account") {
      const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
      const claim = { iss: c.client_email, scope: "https://www.googleapis.com/auth/drive", aud: server };
      const text = `${part({ alg: "RS256", typ: "JWT" })}.${part({ ...claim, iat: now, exp: now + 3600 })}`;
      const signed = createSign("RSA-SHA256").update(text).sign(c.private_key, "base64url");
      body = { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${text}.${signed}` };
    } else if (c.type === "authorized_user") {
      const { client_id, client_secret, refresh_token } = c;
      body = { grant_type: "refresh_token", client_id, client_secret, refresh_token };
    } else throw new Error(`${file} is neither a service account nor an authorized user`);
    const r = await request(
      "Google sign-in",
      async () => new Request(server, { method: "POST", body: new URLSearchParams(body) }),
    );
    const got = (await r.json()) as { access_token: string; expires_in: number };
    token = got.access_token;
    until = Date.now() + (got.expires_in - 60) * 1000;
  }
  return async () => {
    if (Date.now() >= until) await (asking ??= ask().finally(() => (asking = undefined)));
    return token;
  };
}

/** drive://<folder id> is a Google Drive folder. The id is the last part of the folder's address. */
export function drive(url: URL): Storage {
  const root = url.hostname + url.pathname.replace(/\/+$/, ""),
    api = process.env.GOOGLE_DRIVE_ENDPOINT ?? "https://www.googleapis.com",
    signIn = google(),
    FOLDER = "application/vnd.google-apps.folder";
  const files = new Map<string, string>(),
    folders = new Map<string, Promise<string>>([["", Promise.resolve(root)]]);
  const call = (what: string, address: string, init: RequestInit = {}) =>
    request(`Drive ${what}`, async () => {
      const headers = {
        "content-type": "application/json",
        ...init.headers,
        authorization: `Bearer ${await signIn()}`,
      };
      return new Request(new URL(address, api), { ...init, headers });
    });
  type Entry = { id: string; name: string; mimeType: string; md5Checksum?: string };
  async function children(id: string) {
    const found: Entry[] = [];
    let pageToken = "";
    do {
      const query = new URLSearchParams({
        q: `'${id}' in parents and trashed = false`,
        fields: "nextPageToken,files(id,name,mimeType,md5Checksum)",
        orderBy: "createdTime",
        pageSize: "1000",
        supportsAllDrives: "true",
        includeTasksFromAllDrives: "true",
        ...(pageToken && { pageToken }),
      });
      const page = (await (await call("list", `/drive/v3/files?${query}`)).json()) as {
        files: Entry[];
        nextPageToken?: string;
      };
      found.push(...page.files);
      pageToken = page.nextPageToken ?? "";
    } while (pageToken);
    return found;
  }
  function folder(path: string): Promise<string> {
    const known = folders.get(path);
    if (known) return known;
    const cut = path.lastIndexOf("/");
    const made = (async () => {
      const parent = await folder(path.slice(0, Math.max(cut, 0)));
      const body = JSON.stringify({ name: path.slice(cut + 1), mimeType: FOLDER, parents: [parent] });
      const r = await call("new folder", "/drive/v3/files?supportsAllDrives=true&fields=id", { method: "POST", body });
      return ((await r.json()) as { id: string }).id;
    })();
    folders.set(path, made);
    made.catch(() => folders.delete(path));
    return made;
  }
  return {
    async *list() {
      const found = new Map<string, string>();
      // Drive allows two files with one name. The oldest is used, everywhere.
      const walk = async (id: string, path: string): Promise<void> => {
        const inside = await children(id);
        for (const f of inside)
          if (f.md5Checksum && !found.has(path + f.name)) {
            found.set(path + f.name, f.md5Checksum);
            files.set(path + f.name, f.id);
          }
        for (const f of inside)
          if (f.mimeType === FOLDER) {
            if (!folders.has(path + f.name)) folders.set(path + f.name, Promise.resolve(f.id));
            await walk(f.id, `${path}${f.name}/`);
          }
      };
      await walk(root, "");
      yield* grouped([...found].map(([name, version]) => ({ name, version })));
    },
    /** Only files that the last list had, or that were written here. Drive finds files by id, not by path. */
    async stat(name) {
      const id = files.get(name),
        fields = "fields=md5Checksum,size&supportsAllDrives=true";
      const r = id && (await call(`stat ${name}`, `/drive/v3/files/${id}?${fields}`));
      if (!r) return;
      const f = (await r.json()) as { md5Checksum: string; size: string };
      return { version: f.md5Checksum, size: Number(f.size) };
    },
    async read(name, part) {
      const address = `/drive/v3/files/${files.get(name)}?alt=media&supportsAllDrives=true`,
        r = await call(`read ${name}`, address, { headers: range(part) });
      return new Uint8Array(await r.arrayBuffer());
    },
    async write(name, data) {
      const id = files.get(name),
        cut = name.lastIndexOf("/");
      const about = id ? {} : { name: name.slice(cut + 1), parents: [await folder(name.slice(0, Math.max(cut, 0)))] };
      const start = await call(
        `write ${name}`,
        `/upload/drive/v3/files${id ? `/${id}` : ""}?uploadType=resumable&supportsAllDrives=true&fields=id,md5Checksum`,
        { method: id ? "PATCH" : "POST", body: JSON.stringify(about) },
      );
      const body = data as Uint8Array<ArrayBuffer>,
        headers = { "content-type": "application/octet-stream" };
      const r = await call(`write ${name}`, required(start.headers.get("location")), { method: "PUT", body, headers });
      const made = (await r.json()) as { id: string; md5Checksum: string };
      files.set(name, made.id);
      return made.md5Checksum;
    },
  };
}
