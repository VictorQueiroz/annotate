import { required } from "../src/required.ts";
// Drives the page at phone size against the invented job in fixture/, with a server of its own.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { suite } from "./suite.ts";
import { chromium } from "playwright";

const jobs = mkdtempSync(join(tmpdir(), "annotate-"));
const home = join(jobs, ".home"),
  far = mkdtempSync(join(tmpdir(), "annotate-far-"));
cpSync(new URL("../fixture/demo", import.meta.url), join(jobs, "demo"), { recursive: true });
const annotations = () => {
  try {
    const at = join(jobs, "demo/annotations");
    return readdirSync(at)
      .sort()
      .map((f) => JSON.parse(readFileSync(join(at, f), "utf8")) as import("../src/jobs.ts").Saved);
  } catch {
    return [];
  }
};
let server: ReturnType<typeof spawn> | undefined;
async function serve() {
  server = spawn(
    process.execPath,
    [
      join(import.meta.dirname, "../dist/cli.js"),
      "serve",
      "--folder",
      jobs,
      "--port",
      "5182",
      "--remote",
      `folder:${far}`,
    ],
    { env: { ...process.env, ANNOTATE_HOME: home } },
  );
  required(server.stderr).pipe(process.stderr);
  for await (const text of required(server.stdout)) {
    const link = String(text).match(/http:\S+/)?.[0];
    if (link) return link.replace(/\/\/[^:]+/, "//localhost");
  }
  throw new Error("the server did not start");
}
const stopped = () => new Promise((done) => (required(server).once("exit", done), required(server).kill()));
const browser = await chromium.launch({ channel: "chromium" });
const { test, finish } = suite();
after(async () => {
  await browser.close();
  await stopped();
  rmSync(jobs, { recursive: true });
  rmSync(far, { recursive: true });
});

test("annotations are saved, kept while offline, changed and resumed", { timeout: 60_000 }, async () => {
  const link = await serve();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (e) => e.message === "Invalid video id" || errors.push(e.message));
  const tap = (name: string | RegExp) => page.getByRole("button", { name }).tap();
  const status = (text: string) => page.locator("header").getByText(text).waitFor();
  await page.goto(link);
  assert.ok(!page.url().includes("key="), "the key does not stay in the address");
  await tap(/Start \(0 of 3\)/);

  // One tap saves and opens the next task.
  await tap(/The new bridge is safe/);
  await page.getByText("2 of 3").waitFor();
  await status("Saved");
  assert.deepEqual(annotations()[0].values, { problems: [], statement: "draft" });
  assert.equal(annotations()[0].source, "material check");

  // The server goes away. The annotation waits on the phone, also through a reload, and is stored once.
  await stopped();
  await status("Offline");
  await tap("Write another one");
  await page.getByRole("textbox").fill("The town could use a bigger library.");
  await tap("Save and continue");
  await status("Offline, 1 kept here");
  assert.equal(annotations().length, 1);
  await serve();
  await status("Saved");
  assert.equal(annotations().length, 2);
  assert.equal(annotations()[1].written.statement, "The town could use a bigger library.");
  await page.reload();
  await status("Saved");

  // A clip has to be played, unless it is reported as broken.
  await page.getByText("3 of 3").waitFor();
  await tap(/The meeting was moved/);
  await page.getByText("Play the clip first.").waitFor();
  assert.equal(annotations().length, 2);
  await tap("Clip does not play");
  await tap(/The meeting was moved/);
  // A finished job is folded away.
  await page.getByText("Nothing to annotate now.").waitFor();
  assert.equal(await page.getByRole("button", { name: /Review the annotations/ }).isVisible(), false);
  await page.getByText("Finished (1)").tap();
  await tap(/Review the annotations \(3 of 3\)/);

  // A changed annotation is added beside the old one.
  await tap("I can't tell");
  await status("Saved");
  await page.waitForFunction(() => !document.querySelector("header")?.textContent?.includes("Saving"));
  assert.equal(annotations().length, 4);
  assert.deepEqual(
    annotations()
      .filter((a) => a.task === "d1")
      .map((a) => a.values.statement),
    ["draft", "cant_tell"],
  );
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

  // An open page shows a new job by itself. Its files play, and written annotations have a button.
  const at = join(jobs, "words");
  mkdirSync(join(at, "media"), { recursive: true });
  writeFileSync(join(at, "media/a b.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"/>');
  writeFileSync(join(at, "media/other.txt"), "not named by a job");
  const words = {
    id: "words",
    title: "Describe pictures",
    fields: [
      { key: "words", ask: "What is this?", type: "text" },
      { key: "good", ask: "Is it sharp?", type: "choice", options: [{ value: "yes", label: "Yes" }] },
      { key: "more", ask: "Anything else?", type: "text", optional: true },
    ],
    tasks: [{ id: "50% / x", media: [{ type: "image", file: "media/a b.svg", alt: "A box" }] }],
  };
  await page.goto(link);
  await page.getByText("Nothing to annotate now.").waitFor();
  writeFileSync(join(at, "job.json"), JSON.stringify(words));
  await tap(/Start \(0 of 1\)/);
  await page.waitForFunction(() => document.querySelector("img")?.naturalWidth === 40);
  await tap("Yes");
  assert.equal(await page.getByRole("button", { name: "Write your text" }).isDisabled(), true);
  await page.getByLabel("What is this?").fill("A box");
  await tap("Save and continue");
  await page.getByText("Nothing to annotate now.").waitFor();
  await status("Saved");
  await page.waitForFunction(() => !document.querySelector("header")?.textContent?.includes("Saving"));
  const [name] = readdirSync(join(at, "annotations"));
  const text = readFileSync(join(at, "annotations", name), "utf8");
  assert.deepEqual((JSON.parse(text) as import("../src/jobs.ts").Saved).values, {
    words: "A box",
    good: "yes",
    more: "",
  });
  for (let i = 0; !existsSync(join(far, "words/annotations", name)); i++) {
    assert.ok(i < 50, "the annotation reaches the remote");
    await new Promise((done) => setTimeout(done, 100));
  }

  const base = new URL(link).origin,
    get = (path: string, headers = {}) => context.request.get(base + path, { headers });
  const part = await get("/api/v2/jobs/words/tasks/50%25%20%2F%20x/media/0", { range: "bytes=1-3" });
  assert.deepEqual([part.status(), await part.text()], [206, "svg"]);
  assert.equal((await get("/api/v2/jobs/words/tasks/50%25%20%2F%20x/media/0", { range: "bytes=999-" })).status(), 416);
  for (const path of ["1", "-1", "job.json", "..%2fjob.json", "%E0%A4%A"])
    assert.ok((await get(`/api/v2/jobs/words/tasks/50%25%20%2F%20x/media/${path}`)).status() >= 400, path);
  assert.equal(
    (await fetch(`${base}/api/v2/jobs/words/tasks/50%25%20%2F%20x/media/0`)).status,
    401,
    "files need the key too",
  );
  await page.close();
  assert.deepEqual(errors, []);
});

/** A tone in the left channel and a click in the right one, at a rate that no sound card uses. */
function wav(seconds: number, frequency: number) {
  const rate = 16000,
    count = seconds * rate,
    out = Buffer.alloc(44 + count * 4);
  out.write("RIFF", 0);
  out.writeUInt32LE(36 + count * 4, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(2, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 4, 28);
  out.writeUInt16LE(4, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(count * 4, 40);
  for (let i = 0; i < count; i++) {
    const loud = Math.floor(i / rate) % 2 ? 0.1 : 0.8;
    out.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * i) / rate) * loud * 32767), 44 + i * 4);
    out.writeInt16LE(i === rate * 2 ? 32767 : 0, 46 + i * 4);
  }
  return out;
}

test("sections of a recording are marked, kept, checked and opened again", { timeout: 120_000 }, async () => {
  if (!server) await serve();
  const link = "http://localhost:5182/",
    key = readFileSync(join(home, "key"), "utf8").trim(),
    at = join(jobs, "sounds");
  mkdirSync(join(at, "media"), { recursive: true });
  writeFileSync(join(at, "media/a.wav"), wav(8, 440));
  const job = {
    id: "sounds",
    title: "Who speaks when",
    categories: [
      { id: "turns", title: "Turns", categories: [{ id: "mark", title: "Mark them", intro: "Each turn once." }] },
      { id: "sum", title: "Sum it up" },
    ],
    fields: [
      {
        key: "turns",
        ask: "Mark each turn",
        type: "sections",
        fields: [
          {
            key: "who",
            ask: "Who speaks?",
            type: "choice",
            options: [
              { value: "a", label: "Anna" },
              { value: "b", label: "Ben" },
            ],
          },
        ],
      },
      { key: "proof", ask: "Something to show?", type: "files", optional: true },
    ],
    tasks: [
      { id: "sum", title: "All of it", category: "sum", relations: [{ kind: "after", task: "one" }] },
      {
        id: "one",
        title: "First",
        category: "turns/mark",
        media: [{ type: "audio", file: "media/a.wav", alt: "A talk" }],
      },
    ],
  };
  // The question about sections needs a recording in every task.
  Object.assign(job.tasks[0], { media: [{ type: "audio", file: "media/a.wav" }] });
  writeFileSync(join(at, "job.json"), JSON.stringify(job));

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  page.on("console", (m) => m.type() === "error" && !/409|Failed to load/.test(m.text()) && errors.push(m.text()));
  const tap = (name: string | RegExp) => page.getByRole("button", { name, exact: true }).tap();
  const saved = () => {
    try {
      const all = readdirSync(join(at, "annotations")).sort();
      return all.map(
        (f) =>
          JSON.parse(readFileSync(join(at, "annotations", f), "utf8")) as {
            task: string;
            material: string;
            values: { turns: import("../src/jobs.ts").Section[]; proof: { name: string }[] };
          },
      );
    } catch {
      return [];
    }
  };
  await page.goto(`${link}?key=${key}`);
  const shot = async (name: string) =>
    process.env.SHOTS && (await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`), fullPage: true }));
  await page.getByText("Mark them").waitFor();
  await shot("steps");

  // A task that comes after another one is shown, and cannot be annotated yet.
  await page.getByRole("button", { name: /Sum it up/ }).tap();
  await page.getByRole("heading", { name: "All of it" }).waitFor();
  await page.getByText("Another task comes first.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Another task comes first" }).isDisabled(), true);
  await tap("Open it");
  await page.getByRole("heading", { name: "First" }).waitFor();
  await page.getByText("Turns › Mark them").waitFor();
  await page.getByRole("button", { name: /Comes before All of it/ }).waitFor();

  // The picture shows the samples: loud seconds are tall, quiet ones are not, and nothing is drawn twice.
  await page.getByText("Reading the recording").waitFor({ state: "detached" });
  const canvas = page.locator("canvas");
  /** After a tap, the view glides to its place. */
  const rest = () => page.locator("canvas[data-moving='']").waitFor();
  const columns = async () => {
    await tap("Show all");
    await rest();
    return canvas.evaluate((c: HTMLCanvasElement) => {
      const two =
        new OffscreenCanvas(c.width, c.height).getContext("2d") ??
        (() => {
          throw Error("Missing browser fixture");
        })();
      // WebGL keeps a picture only for the frame that drew it, so this asks for one and reads it in the same frame.
      (
        document.querySelector<HTMLElement>("[aria-label='Show all']") ??
        (() => {
          throw Error("Missing browser fixture");
        })()
      ).click();
      return new Promise<number[]>((done) =>
        requestAnimationFrame(() => {
          two.drawImage(c, 0, 0);
          const { data } = two.getImageData(0, 0, c.width, c.height),
            out: number[] = [];
          for (let x = 0; x < c.width; x++) {
            let n = 0;
            for (let y = 24; y < c.height / 2 - 8; y++) if (data[(y * c.width + x) * 4 + 3] > 150) n++;
            out.push(n);
          }
          done(out);
        }),
      );
    });
  };
  await tap("Zoom in");
  const shown = await columns();
  const mean = (from: number, to: number) => {
    const part = shown.slice((from / 8) * shown.length + 3, (to / 8) * shown.length - 3);
    return part.reduce((a, b) => a + b, 0) / part.length;
  };
  assert.ok(mean(0, 1) > 4 * mean(1, 2), `loud ${mean(0, 1)}, quiet ${mean(1, 2)}`);
  assert.ok(mean(2, 3) > 4 * mean(3, 4));
  assert.deepEqual(await page.locator("canvas + div span:not([data-note])").allTextContents(), [
    "0:00",
    "0:02",
    "0:04",
    "0:06",
    "0:08",
  ]);

  // A section is drawn, moved at its edge, typed and marked while listening.
  const drag = async (from: number, to: number) => {
    // A tap on something further down may have moved the page.
    const box = required(await canvas.boundingBox()),
      x = (s: number) => box.x + (s / 8) * box.width,
      y = box.y + 70;
    await page.mouse.move(x(from), y);
    await page.mouse.down();
    await page.mouse.move(x((from + to) / 2), y);
    await page.mouse.move(x(to), y);
    await page.mouse.up();
  };
  const time = (which: string) => page.getByLabel(which).inputValue();
  await drag(5, 7);
  const near = (text: string, s: number) => assert.ok(Math.abs(+text.split(":")[1] - s) < 0.05, `${text} is ${s}`);
  near(await time("Start of section 1"), 5);
  near(await time("End of section 1"), 7);
  await drag(7, 6);
  near(await time("End of section 1"), 6);
  assert.equal(await page.getByRole("button", { name: "Section 1: choose an answer" }).isDisabled(), true);
  await tap("Ben");
  await drag(1, 2);
  // It is the first one now, because it begins earlier.
  near(await time("Start of section 1"), 1);
  await tap("Anna");
  await page.getByLabel("End of section 1").fill("2.25");
  await page.getByLabel("End of section 1").press("Enter");
  assert.equal(await time("End of section 1"), "0:02.250");
  await shot("sections");
  await tap("Play section 1");
  await page.getByRole("button", { name: "Pause", exact: true }).waitFor();
  await page.getByRole("button", { name: "Play", exact: true }).waitFor();
  assert.match(await page.locator("[role=group]:has(canvas)").last().innerText(), /0:02\.25\s*\/ 0:08\.00/);

  // While it plays, the view can be scrolled away from the sound. It follows again when playing begins again.
  await canvas.focus();
  await page.keyboard.press("Home");
  await tap("Zoom in");
  await tap("Zoom in");
  await tap("Play");
  /** The first and the last time on the ruler. */
  const ruler = async () => {
    const all = await page.locator("canvas + div span:not([data-note])").allTextContents();
    return [all[0], required(all.at(-1))].map((t) => +t.split(":")[1]) as [number, number];
  };
  await page.waitForTimeout(900);
  assert.ok((await ruler())[1] < 5, `the view is at the sound, and ends at ${await ruler()}`);
  await canvas.hover();
  await page.mouse.wheel(5000, 0);
  await page.waitForTimeout(500);
  assert.equal((await ruler())[1], 8);
  await page.getByRole("button", { name: "Pause", exact: true }).waitFor();
  await tap("Pause");
  await tap("Play");
  await page.waitForTimeout(900);
  assert.ok((await ruler())[1] < 8, "it is back at the sound");
  await tap("Pause");
  await tap("Show all");

  // An image is added, and what was begun outlives a reload.
  const png = await page.screenshot({ clip: { x: 0, y: 0, width: 20, height: 20 } });
  await page.locator("input[type=file]").setInputFiles({ name: "proof.png", mimeType: "image/png", buffer: png });
  await page.getByAltText("proof.png").waitFor();
  await page.reload();
  await page.getByAltText("proof.png").waitFor();
  assert.equal(await time("End of section 1"), "0:02.250");
  await page.getByText("Reading the recording").waitFor({ state: "detached" });
  await tap("Save and continue");

  // That was the last open task, but it was what the other one waited for.
  await page.getByRole("heading", { name: "All of it" }).waitFor();
  const [one] = saved();
  assert.equal(one.task, "one");
  assert.deepEqual(
    one.values.turns.map((s) => [s.to === 2.25 || Math.abs(s.to - 6) < 0.05, s.values.who]),
    [
      [true, "a"],
      [true, "b"],
    ],
  );
  assert.equal(one.values.proof[0].name, "proof.png");

  // The recording is replaced while the page shows the task. It is open again, with what it was before.
  await page.goto(`${link}#/sounds/one`);
  await page.getByText(/annotated\. A new annotation replaces it/).waitFor();
  writeFileSync(join(at, "media/a.wav"), wav(4, 440));
  await page.getByText(/This has changed since you annotated it/).waitFor({ timeout: 15_000 });
  await page.getByText("The recording “media/a.wav” has other content.").waitFor();
  assert.equal(await page.getByRole("listitem", { name: "Section 1" }).count(), 0);
  await shot("reopened");
  await tap("Start from what you had");
  await page.getByText("Reading the recording").waitFor({ state: "detached" });
  assert.equal(await page.getByRole("button", { name: "Section 2 is not in the recording" }).isDisabled(), true);
  await tap("Remove section 2");
  await tap("History (1)");
  await page.getByText("For an earlier version").waitFor();
  await page.getByText(/0:01\.\d+ to 0:02\.250 · Anna/).waitFor();
  await shot("history");
  await tap("Save and continue");
  await page.waitForFunction(() => location.hash.length < 3 || location.hash.endsWith("sum"));
  for (let i = 0; saved().length < 2; i++) {
    assert.ok(i < 50, "the second annotation is saved");
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(saved()[1].values.turns.length, 1);
  assert.notEqual(saved()[1].material, one.material);

  // Somebody changes the task while a person is at work. What they have is offered again.
  await page.goto(`${link}#/sounds/sum`);
  await page.getByRole("heading", { name: "All of it" }).waitFor();
  await page.getByText("Reading the recording").waitFor({ state: "detached" });
  await tap("Mark from here");
  await canvas.focus();
  await page.keyboard.press("End");
  await page.keyboard.press("m");
  await tap("Ben");
  Object.assign(job.tasks[0], { note: "Also the short ones." });
  writeFileSync(join(at, "job.json"), JSON.stringify(job));
  await page.getByText("This task has changed since you began it.").waitFor({ timeout: 15_000 });
  await tap("Start from what you had");
  await page.getByText("Reading the recording").waitFor({ state: "detached" });
  assert.equal(await time("End of section 1"), "0:04.000");
  await tap("Save and continue");
  for (let i = 0; saved().length < 3; i++) {
    assert.ok(i < 50, "the third annotation is saved");
    await new Promise((done) => setTimeout(done, 100));
  }

  // A file that is damaged on its way is not shown.
  await page.goto(link);
  await page.route("**/media/0*", async (route) => {
    const r = await route.fetch(),
      body = await r.body();
    body[body.length - 1] ^= 1;
    await route.fulfill({ response: r, body });
  });
  await page.goto(`${link}#/sounds/one`);
  await page.reload();
  await page.getByText("A file is not the one this task was made for.").first().waitFor();
  assert.equal(await page.locator("canvas").count(), 0);
  assert.equal(
    await page.getByRole("button", { name: "A file is not the one this task was made for" }).isDisabled(),
    true,
  );
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.close();
  assert.deepEqual(errors, []);
});

test("the page shows what it can do, and finds any task", { timeout: 60_000 }, async () => {
  if (!server) await serve();
  const link = "http://localhost:5182/",
    key = readFileSync(join(home, "key"), "utf8").trim(),
    at = join(jobs, "many");
  mkdirSync(join(at, "tasks"), { recursive: true });
  const question = { key: "ok", ask: "Is it right?", type: "choice", options: [{ value: "yes", label: "Yes" }] },
    job = {
      id: "many",
      title: "Many texts",
      categories: [
        { id: "a", title: "Early" },
        { id: "b", title: "Late" },
      ],
      fields: [question],
    };
  writeFileSync(join(at, "job.json"), JSON.stringify(job));
  for (let n = 100; n < 230; n++)
    writeFileSync(
      join(at, `tasks/t${n}.json`),
      JSON.stringify({
        title: `Text ${n}`,
        category: n < 220 ? "a" : "b",
        ...(n === 229 && { relations: [{ kind: "after", task: "t100" }] }),
      }),
    );
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage(),
    errors: string[] = [],
    tap = (name: string | RegExp) => page.getByRole("button", { name }).tap(),
    shot = (name: string) =>
      process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, `${name}.png`), fullPage: true }) : undefined,
    rows = page.getByRole("list", { name: "Tasks" }).getByRole("listitem");
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  // The first visit offers an introduction, with a recording to practise on. Nothing of that is saved.
  await page.goto(`${link}?key=${key}`);
  const card = page.locator("[data-slot=card]").filter({ hasText: "Many texts" });
  await card.getByText("Start (0 of 130)").waitFor();
  await shot("home");
  await tap("Try it");
  await page.getByText("Reading the recording").waitFor({ state: "detached" });
  await tap("Mark from here");
  await page.getByRole("application").focus();
  await page.keyboard.press("End");
  await page.keyboard.press("m");
  await tap("A high tone");
  await page.getByRole("listitem", { name: "Section 1" }).waitFor();
  await shot("intro");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes("draft")).length), 0);
  await tap("To the jobs");
  await card.waitFor();
  assert.equal(await page.getByRole("button", { name: "Try it" }).count(), 0, "it is offered once");
  await tap("What you can do here");
  await tap("See the steps of “Many texts”");

  // The list comes in parts, and can be narrowed. The way back from a task leads to the same list.
  await tap("Show more (100 of 130)");
  await page.waitForFunction(() => document.querySelectorAll("[aria-label=Tasks] li").length === 130);
  assert.equal(await rows.last().getByLabel("Another task comes first").count(), 1);
  await page.getByLabel("Category").selectOption("b");
  await page.waitForFunction(() => document.querySelectorAll("[aria-label=Tasks] li").length === 10);
  await page.getByLabel("Category").selectOption("");
  await page.getByLabel("Search tasks").fill("text 10");
  await page.waitForFunction(() => document.querySelectorAll("[aria-label=Tasks] li").length === 10);
  await tap(/Text 100/);
  await page.getByRole("heading", { name: "Text 100" }).waitFor();
  await tap("Yes");
  await page.getByRole("heading", { name: "Text 101" }).waitFor();
  await tap("All tasks");
  await rows.first().getByLabel("Annotated").waitFor();
  assert.equal(await rows.count(), 10);
  assert.equal(await page.getByLabel("Search tasks").inputValue(), "text 10");
  await page.reload();
  await rows.first().getByLabel("Annotated").waitFor();
  assert.equal(await page.getByLabel("Search tasks").inputValue(), "text 10", "a reload keeps the list");

  // A changed task shows on the first page, and has a list of its own. An open list follows by itself.
  writeFileSync(join(at, "tasks/t100.json"), JSON.stringify({ title: "Text 100, corrected", category: "a" }));
  await rows.first().getByLabel("Changed").waitFor({ timeout: 15_000 });
  await tap("All jobs");
  await card.getByRole("button", { name: "1 task has changed since you annotated" }).tap();
  await page.getByText("Changed since you annotated it").waitFor();
  assert.equal(await rows.count(), 1);
  await shot("list");
  await tap(/Text 100, corrected/);
  await page.getByText(/This has changed since you annotated it/).waitFor();
  await tap("Start from what you had");
  await tap("Yes");
  await page.getByRole("heading", { name: "Text 101" }).waitFor();
  await tap("All tasks");
  await page.getByText("Nothing has changed since you annotated it.").waitFor();
  await tap("All jobs");
  await card.getByRole("button", { name: "All tasks" }).tap();
  await page.waitForFunction(() => document.querySelectorAll("[aria-label=Tasks] li").length === 100);
  await shot("tasks");

  // A disabled task stays in the list, says why, and cannot be annotated. The next one does not stop at it.
  assert.equal(
    await page.getByRole("button", { name: /^Disabled/ }).count(),
    0,
    "a job without any does not mention it",
  );
  const off = { title: "Text 101", category: "a", disabled: "This text is a copy" };
  writeFileSync(join(at, "tasks/t101.json"), JSON.stringify(off));
  await page.getByRole("button", { name: "Disabled (1)" }).tap({ timeout: 15_000 });
  await page.getByText("Early · Disabled: This text is a copy").waitFor();
  assert.equal(await rows.count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await shot("disabled list");
  await tap(/Text 101/);
  await page.getByText("This task is disabled, so there is nothing to do here.").waitFor();
  await tap("Yes");
  assert.equal(await page.getByRole("button", { name: "This task is disabled" }).isDisabled(), true);
  await shot("disabled task");
  await tap("All tasks");
  await tap("All jobs");
  await tap("Continue (1 of 129)");
  await page.getByRole("heading", { name: "Text 102" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await context.close();
  assert.deepEqual(errors, []);
});

const api = async (path: string, body?: object, headers: Record<string, string> = {}) => {
  const r = await fetch(`http://localhost:5182/api/v2/${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${readFileSync(join(home, "key"), "utf8").trim()}`, ...headers },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: (await r.json()) as { material: string; error: string } };
};

test("the API is closed to other pages and to people without the key", { timeout: 20_000 }, async () => {
  assert.equal((await api("overview")).status, 200);
  assert.equal((await api("overview", undefined, { origin: "http://localhost:5182" })).status, 200);
  assert.equal((await api("refresh", {}, { origin: "http://evil.example" })).status, 403);
  assert.equal((await api("overview", undefined, { authorization: "" })).status, 401);
  assert.equal((await api("nothing")).status, 404);
  assert.equal((await api("jobs/demo/tasks?limit=x")).status, 409);
  const events = await fetch("http://localhost:5182/api/v2/events");
  assert.equal(events.status, 401);
});

test("an annotation to a changed or removed job is refused after a reconnect", { timeout: 20_000 }, async () => {
  const file = join(jobs, "demo/job.json"),
    job = JSON.parse(readFileSync(file, "utf8")) as { tasks: object[] },
    { material } = (await api("jobs/demo/tasks/d1")).body,
    annotation = { values: { statement: "draft" }, written: {}, plays: 0, seconds: 1 };
  const ask = (save: string) => api("annotations", { save, job: "demo", task: "d1", material, annotation });
  assert.equal((await ask("00000000000000aa")).status, 200);
  const before = annotations().length;
  assert.equal((await ask("00000000000000aa")).status, 200);
  assert.equal(annotations().length, before, "the same annotation sent twice is stored once");

  writeFileSync(file, JSON.stringify({ ...job, source: "observer" }) + "\n");
  const changed = await ask("00000000000000bb");
  assert.equal(changed.status, 409);
  assert.match(changed.body.error, /has changed/);
  writeFileSync(file, "{");
  assert.equal((await ask("00000000000000dd")).status, 500, "a broken job loses no annotation");
  writeFileSync(file, JSON.stringify({ ...job, tasks: job.tasks.slice(1) }) + "\n");
  const gone = await ask("00000000000000cc");
  assert.equal(gone.status, 409);
  assert.match(gone.body.error, /no longer exists/);
  assert.equal(annotations().length, before);
});

await finish();
