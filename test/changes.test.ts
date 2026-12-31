import { required } from "../src/required.ts";
// A file that somebody annotated changes. Only its task opens again, and the page says which marked part is different.
// The same few functions do this for images, recordings, videos and texts, so one job here has all of them.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { suite } from "./suite.ts";
import { chromium } from "playwright";
import { changes, type Seen } from "../src/jobs.ts";
import { acceptPrints, lookApart, lookOf, partsOf, soundApart, soundOf, timesIn } from "../src/prints.ts";
import { bytesOf, soundOf as soundIn } from "../src/sound.ts";

const folder = mkdtempSync(join(tmpdir(), "annotate-changes-")),
  here = (name: string) => new URL(`recording/${name}`, import.meta.url);
for (const id of ["film", "sound", "face", "text"]) mkdirSync(join(folder, id, "media"), { recursive: true });

/** Four seconds of a tone. `other` has another one between two times. */
function wav(gain = 1, other?: [number, number]) {
  const rate = 16000,
    out = Buffer.alloc(44 + rate * 4 * 2);
  out.write("RIFF", 0);
  out.writeUInt32LE(out.length - 8, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(out.length - 44, 40);
  for (let n = 0; n < rate * 4; n++) {
    const t = n / rate,
      f = other && t >= other[0] && t < other[1] ? 2200 : 330;
    out.writeInt16LE(Math.round(9000 * gain * Math.sin(2 * Math.PI * f * t)), 44 + n * 2);
  }
  return out;
}
const browser = await chromium.launch({ channel: "chromium", args: ["--autoplay-policy=no-user-gesture-required"] });
/** A picture with a face of sorts. `eye` moves, and `quality` is how well it is saved. */
async function picture(eye: number, quality: number) {
  const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
  await page.setContent(
    `<body style="margin:0"><svg width="640" height="480"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#246"/>
    <stop offset="1" stop-color="#eb8"/></linearGradient></defs><rect width="640" height="480" fill="url(#g)"/>
    <circle cx="320" cy="240" r="150" fill="#fd9"/><circle cx="${eye}" cy="190" r="24"/><circle cx="380" cy="190" r="24"/></svg>`,
  );
  const jpeg = await page.screenshot({ type: "jpeg", quality });
  await page.close();
  return jpeg;
}
const IN: Record<string, string> = { "a.wav": "sound", "film.mp4": "film" },
  put = (name: string, data: Buffer) => writeFileSync(join(folder, IN[name] ?? "face", "media", name), data);
put("face.jpg", await picture(260, 90));
put("other.jpg", await picture(200, 90));
put("a.wav", wav());
put("film.mp4", readFileSync(here("film.mp4")));
const parts = { key: "parts", ask: "Which parts?", type: "sections" },
  tone = { key: "ok", ask: "Is it good?", type: "choice", options: [{ value: "yes", label: "Yes" }] };
const define = (words: string) => {
  for (const [id, field, task] of [
    ["film", { ...parts, regions: true }, { media: [{ type: "video", file: "media/film.mp4" }] }],
    ["sound", parts, { media: [{ type: "audio", file: "media/a.wav" }] }],
    [
      "face",
      tone,
      {
        media: [
          { type: "audio", file: "media/a2.wav" },
          ...["face", "other"].map((n) => ({ type: "image", file: `media/${n}.jpg` })),
        ],
      },
    ],
    ["text", tone, { text: [{ words: "It was " }, { words, marked: true }, { words: " there." }] }],
  ] as const) {
    writeFileSync(
      join(folder, id, "job.json"),
      JSON.stringify({ id, title: id, fields: [field], tasks: [{ id: "one", title: id, ...task }] }),
    );
  }
};
put("a2.wav", wav(0.5));
define("quiet");

const server = spawn(
  process.execPath,
  [join(import.meta.dirname, "../dist/cli.js"), "serve", "--local", "--folder", folder, "--port", "5191"],
  { env: { ...process.env, ANNOTATE_HOME: join(folder, ".home") }, stdio: ["ignore", "pipe", "inherit"] },
);
const link = await new Promise<string>((done, fail) => {
  server.once("exit", () => fail(new Error("the server did not start")));
  server.stdout.on("data", (text) => {
    const found = String(text).match(/http:\S+/)?.[0];
    if (found) done(found.replace(/\/\/[^:/]+/, "//localhost"));
  });
});
const { test, finish } = suite();
after(async () => {
  await browser.close();
  await new Promise((done) => (server.once("exit", done), server.kill()));
  rmSync(folder, { recursive: true });
});

test("the part that changed is named, for every kind of file", { timeout: 120_000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } }),
    errors: string[] = [];
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await page.goto(link);
  const show = (task: string) => page.goto(`${new URL("/", link)}?app=${Math.random()}#/${task}/one`),
    prints = () =>
      ["film", "sound", "face"].flatMap((id) => {
        const dir = join(folder, id, "prints");
        return existsSync(dir)
          ? readdirSync(dir)
              .filter((name) => !name.endsWith(".part"))
              .map((f) => readFileSync(join(dir, f), "utf8"))
          : [];
      }),
    until = async (what: string, ready: () => boolean | Promise<boolean>) => {
      for (let i = 0; !(await ready()); i++) {
        assert.ok(i < 150, what);
        await new Promise((done) => setTimeout(done, 100));
      }
    };
  let saves = 0;
  /** Saves as a program would. The page has to make the prints when somebody opens the task. */
  const annotate = (task: string, values: object) =>
    page.evaluate(
      async ([task, values, save]) => {
        const { material } = (await (await fetch(`/api/v2/jobs/${task}/tasks/one`)).json()) as { material: string },
          annotation = { values, written: {}, plays: 0, seconds: 1 },
          r = await fetch("/api/v2/annotations", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ save, job: task, task: "one", material, annotation }),
          });
        if (!r.ok) throw new Error(await r.text());
      },
      [task, values, (++saves).toString(16).padStart(16, "0")] as const,
    );
  const box = { x: 0.65, y: 0.1, width: 0.25, height: 0.35 },
    corner = { x: 0.05, y: 0.6, width: 0.25, height: 0.3 };
  await annotate("film", { parts: [{ from: 0.5, to: 2.5, region: corner }, { from: 0.5, to: 2.5, region: box }, { from: 2.7, to: 3.9 }] }); // prettier-ignore
  await annotate("sound", { parts: [{ from: 0, to: 1 }, { from: 2, to: 3 }] }); // prettier-ignore
  await annotate("text", { ok: "yes" });
  for (const [n, task] of ["film", "sound"].entries()) {
    await show(task);
    await until(`${task} has prints`, () => prints().length === n + 1);
  }
  // Somebody who saves on the page leaves the prints as well.
  await show("face");
  await page
    .getByRole("radio", { name: "Yes" })
    .or(page.getByRole("button", { name: "Yes" }))
    .first()
    .click();
  await until("face has prints", () => prints().length === 3);
  assert.ok(Math.max(...prints().map((k) => k.length)) < 40_000, "they are small");

  const box_ = page.getByText(/This has changed since you annotated it/).locator("..");
  const says = async () => {
    await page.getByText("Comparing what you annotated").waitFor({ state: "detached" });
    return (await box_.innerText()).replace(/\s+/g, " ");
  };
  // The film and the picture are only saved again, and the recording is a little softer.
  put("film.mp4", readFileSync(here("film-again.mp4")));
  put("a.wav", wav(0.8));
  put("face.jpg", await picture(260, 40));
  await show("film");
  await page.getByText(/No difference was found in/).waitFor();
  assert.match(await says(), /in section 1 .*, section 2 .* and section 3|in Section 1 .*, Section 2 .* and Section 3/);
  assert.doesNotMatch(await says(), /different/);
  await show("sound");
  await page.getByText(/No difference was found in/).waitFor();
  assert.doesNotMatch(await says(), /different/);
  await show("face");
  await page.getByText(/No difference was found in the image “media\/face.jpg”/).waitFor();

  // Now one region of the film for a second, and its sound for half a second.
  put("film.mp4", readFileSync(here("film-edited.mp4")));
  put("a.wav", wav(1, [2.4, 2.7]));
  put("face.jpg", await picture(235, 90));
  await show("film");
  await page.getByText(/Section 2 .*: its region looks different/).waitFor();
  let text = await says();
  assert.match(text, /Section 2 \(0:00\.5 to 0:02\.5\): its region looks different .* at 0:01\.\d/);
  assert.match(text, /Section 3 \(0:02\.7 to 0:03\.9\): the sound is different from 0:0(2\.9|3\.0) to 0:03\.[56]/);
  assert.match(text, /No difference was found in Section 1/);
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, "changed.png") });
  await page.getByRole("button", { name: "Start from what you had" }).click();
  const row = (n: number) => page.getByRole("listitem", { name: `Section ${n}` });
  await row(2)
    .getByText(/^This part has changed: its region looks different/)
    .waitFor();
  await row(3)
    .getByText(/^This part has changed: the sound is different/)
    .waitFor();
  assert.equal(await row(1).getByRole("note").count(), 0);
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, "row.png"), fullPage: true });

  // The person confirms it for the new file, and nothing is said to have changed any more.
  await page.getByRole("button", { name: "Save and continue", disabled: false }).click();
  await until("the film is annotated again", () => prints().length === 4);
  await show("film");
  await page.getByText(/Annotated\. A new annotation replaces it/).waitFor();
  assert.equal(await page.getByText("This part has changed").count(), 0);

  await show("sound");
  await page.getByText(/Section 2 \(.*\): the sound is different from 0:02\.4 to 0:02\.7/).waitFor();
  assert.match(await says(), /No difference was found in Section 1/);
  await show("face");
  await page.getByText(/The image “media\/face.jpg”: it looks different in the middle/).waitFor();
  text = await says();
  assert.doesNotMatch(text, /other\.jpg|recording/, "the files that are the same are not named");

  // A text needs no prints. The task with it is open again, and nothing else is.
  define("loud");
  await show("text");
  await page.getByText("The marked text was “quiet”.").waitFor();
  assert.equal(await page.getByText("Comparing what you annotated").count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test("only the task whose file changed is open again", { timeout: 30_000 }, async () => {
  const own = join(folder, "two");
  mkdirSync(own);
  writeFileSync(join(own, "a.wav"), wav());
  writeFileSync(join(own, "b.wav"), wav(0.5));
  const tasks = ["a", "b"].map((id) => ({ id, media: [{ type: "audio", file: `${id}.wav` }] }));
  writeFileSync(join(own, "job.json"), JSON.stringify({ id: "two", title: "Two", fields: [tone], tasks }));
  const headers = { authorization: `Bearer ${new URL(link).searchParams.get("key")}`, "content-type": "application/json" }, // prettier-ignore
    api = async (path: string, body?: object) => {
      const r = await fetch(new URL(`/api/v2/${path}`, link), { headers, ...(body && { method: "POST", body: JSON.stringify(body) }) }); // prettier-ignore
      return {
        status: r.status,
        body: (await r.json()) as {
          material: string;
          files: string[];
          parts: object[];
          annotation: { printed: boolean };
          reopened: { changes: string[] };
        },
      };
    };
  await api("refresh", {});
  for (const task of ["a", "b"]) {
    const { material } = (await api(`jobs/two/tasks/${task}`)).body,
      annotation = { values: { ok: "yes" }, written: {}, plays: 0, seconds: 1 };
    assert.equal((await api("annotations", { save: task.repeat(16), job: "two", task, material, annotation })).status, 200); // prettier-ignore
  }
  const at = "jobs/two/prints/aaaaaaaaaaaaaaaa",
    { files } = (await api("jobs/two/tasks/a")).body,
    part = { media: 0, sum: files[0], sound: "AAAA", long: 4 };
  assert.deepEqual((await api(at)).body, { parts: null });
  assert.equal((await api(at, { parts: [{ ...part, sum: "0".repeat(64) }] })).status, 409, "another file");
  assert.equal((await api(at, { parts: [{ ...part, from: 1, to: 2 }] })).status, 409, "another part");
  assert.equal((await api("jobs/two/prints/cccccccccccccccc", { parts: [part] })).status, 409, "nobody's");
  assert.deepEqual((await api(at, { parts: [part] })).body, { parts: 1 });
  await api(at, { parts: [{ ...part, sound: "BBBB" }] });
  assert.deepEqual((await api(at)).body.parts, [part], "the first ones stay");
  assert.equal((await api("jobs/two/tasks/a")).body.annotation.printed, true);

  writeFileSync(join(own, "a.wav"), wav(1, [1, 2]));
  await api("refresh", {});
  const [a, b] = [(await api("jobs/two/tasks/a")).body, (await api("jobs/two/tasks/b")).body];
  assert.deepEqual(a.reopened.changes, ["The recording “a.wav” has other content"]);
  assert.equal(a.annotation, null);
  assert.ok(b.annotation);
  assert.ok(!b.reopened);
});

test("the sound of a video, as the file has it", { timeout: 30_000 }, async () => {
  const take = async (name: string) => {
    const data = readFileSync(here(name)),
      read = async ({ from, to }: { from: number; to: number }) => data.subarray(from, to),
      found = await soundIn(read, data.length);
    if (!found) return found;
    const all = [found.head];
    for await (const b of bytesOf(read, found.parts)) all.push(b);
    assert.equal(Buffer.concat(all).length, found.size);
    return { small: Buffer.concat(all), whole: data };
  };
  assert.equal(await take("silent.webm"), undefined, "it cannot tell");
  const aac = await take("shapes.mp4");
  assert.ok(aac && aac.small.length < aac.whole.length);
  const opus = required(await take("film.mp4"));
  assert.ok(opus.small.length < opus.whole.length / 4);
  const page = await browser.newPage(),
    // Every sample is the same, at the same time.
    same = await page.evaluate(
      async (both) => {
        const context = new OfflineAudioContext(1, 1, 48000),
          [a, b] = await Promise.all(
            both.map((t) => context.decodeAudioData(Uint8Array.from(atob(t), (c) => c.charCodeAt(0)).buffer)),
          ),
          [x, y] = [a.getChannelData(0), b.getChannelData(0)];
        return { length: x.length, equal: x.length === y.length && x.every((v, i) => v === y[i]) };
      },
      [opus.small.toString("base64"), opus.whole.toString("base64")],
    );
  await page.close();
  assert.ok(same.length > 190_000 && same.equal, JSON.stringify(same));

  // A damaged or hostile file ends in an error or in nothing, and never in a wait.
  for (let n = 0; n < 400; n++) {
    const data = Buffer.from(opus.whole);
    for (let i = 0; i < 4; i++) data[(n * 7919 + i * 104729) % 9000] = (n * 31 + i * 17) & 255;
    const read = async ({ from, to }: { from: number; to: number }) => data.subarray(from, to);
    const found = await soundIn(read, data.length).catch(() => null);
    if (found) assert.ok(found.parts.every((p) => p.from <= p.to && p.to <= data.length));
  }
});

test("looks, sounds and words", async () => {
  const flat = (light: number, spot = 0) => {
    const rgba = new Uint8Array(256 * 256 * 4).fill(light);
    for (let y = 16; y < 48; y++) for (let x = 192; x < 224; x++) rgba.fill(spot || light, (y * 256 + x) * 4, (y * 256 + x) * 4 + 3); // prettier-ignore
    return lookOf(rgba, 16);
  };
  assert.equal(lookApart(flat(100), flat(100)), null);
  assert.equal(lookApart(flat(100), flat(110)), null, "a little lighter all over");
  assert.ok(lookApart(flat(100), flat(160)), "much lighter all over");
  assert.deepEqual(lookApart(flat(100), flat(100, 200)), { x: 0.75, y: 0.0625, width: 0.125, height: 0.125 });
  const times = timesIn(1, 2);
  assert.ok(times.length === 3 && times[0] > 1 && required(times.at(-1)) < 2);
  assert.equal(timesIn(0, 100).length, 10);

  const tone = (f: (t: number) => number) => Float32Array.from({ length: 32000 }, (_, i) => 0.3 * f(i / 8000)),
    print = (x: Float32Array) => soundOf([x], 8000, 1, 3, async () => {}),
    first = await print(tone((t) => Math.sin(2 * Math.PI * 440 * t)));
  assert.deepEqual(soundApart(first, await print(tone((t) => 0.7 * Math.sin(2 * Math.PI * 440 * t))), 1, 3), []);
  const [gap, ...more] = soundApart(first, await print(tone((t) => (t > 2 && t < 2.5 ? 0 : Math.sin(2 * Math.PI * 440 * t)))), 1, 3); // prettier-ignore
  assert.ok(gap && !more.length && Math.abs(gap.from - 2) < 0.15 && Math.abs(gap.to - 2.5) < 0.15, JSON.stringify(gap));

  const fields = [{ key: "p", ask: "?", type: "sections" as const }],
    media = [{ type: "video" as const, file: "v" }, { type: "image" as const, file: "i" }], // prettier-ignore
    said = { values: { p: [{ from: 1, to: 2, values: {}, written: {} }] }, written: {}, plays: 0, seconds: 0 };
  assert.deepEqual(partsOf(fields, { id: "t", media }, said), [
    { media: 0, field: "p", section: 1, from: 1, to: 2 },
    { media: 1 },
  ]);
  assert.throws(
    () => acceptPrints({ parts: [{ media: 5, sum: "x" }] }, [{ media: 0 }], ["x"]),
    /not in the annotation/,
  );
  assert.throws(() => acceptPrints({ parts: [{ media: 0, sum: "x", sound: "<b>" }] }, [{ media: 0 }], ["x"]), /form/);

  const seen = (task: object): Seen => ({ source: "s", fields: [], files: [], task: { id: "t", ...task } }) as Seen;
  const said_ = (a: object, b: object) => changes(seen(a), seen(b));
  assert.deepEqual(said_({ title: "Old" }, { title: "New" }), ["The title was “Old”"]);
  assert.deepEqual(said_({ text: [{ words: "a" }, { words: "b", marked: true }] }, { text: [{ words: "c" }, { words: "b", marked: true }] }), ["Other text was “a”"]); // prettier-ignore
  assert.deepEqual(
    said_({ options: { q: [{ value: "1", label: "One" }, { value: "2", label: "Two" }] } }, { options: { q: [{ value: "1", label: "Uno" }, { value: "3", label: "Three" }] } }), // prettier-ignore
    ["The option “Uno” was “One”", "The option “Two” is gone", "The option “Three” is new"],
  );
});

await finish();
