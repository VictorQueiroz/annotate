import { required } from "../src/required.ts";
// Marks parts of a video and regions of its picture, with a mouse and with a finger, and reads what was saved.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { suite } from "./suite.ts";
import { chromium } from "playwright";
import { accept, refit, type Field, type Region, type Section, type Task } from "../src/jobs.ts";
import { mistakes } from "../src/validate.ts";

const folder = mkdtempSync(join(tmpdir(), "annotate-video-"));
const film = JSON.parse(
  readFileSync(new URL("../fixture/film/job.json", import.meta.url), "utf8"),
) as import("../src/jobs.ts").Job;
for (const id of ["mouse", "finger", "early"]) {
  cpSync(new URL("../fixture/film", import.meta.url), join(folder, id), { recursive: true });
  writeFileSync(join(folder, id, "job.json"), JSON.stringify({ ...film, id }));
}
// A video without sound, taller than wide, and without regions.
mkdirSync(join(folder, "silent/media"), { recursive: true });
cpSync(new URL("recording/silent.webm", import.meta.url), join(folder, "silent/media/a.webm"));
writeFileSync(
  join(folder, "silent/job.json"),
  JSON.stringify({
    id: "silent",
    title: "Silent",
    fields: [{ key: "parts", ask: "Mark the parts", type: "sections" }],
    tasks: [{ id: "one", media: [{ type: "video", file: "media/a.webm" }] }],
  }),
);
const server = spawn(
  process.execPath,
  [join(import.meta.dirname, "../dist/cli.js"), "serve", "--local", "--folder", folder, "--port", "5190"],
  { env: { ...process.env, ANNOTATE_HOME: join(folder, ".home") }, stdio: ["ignore", "pipe", "inherit"] },
);
const link = await new Promise<string>((done, fail) => {
  server.once("exit", () => fail(new Error("the server did not start")));
  server.stdout.on("data", (text) => {
    const found = String(text).match(/http:\S+/)?.[0];
    if (found) done(found.replace(/\/\/[^:/]+/, "//localhost"));
  });
});
const browser = await chromium.launch({ channel: "chromium" });
const { test, finish } = suite();
after(async () => {
  await browser.close();
  await new Promise((done) => (server.once("exit", done), server.kill()));
  rmSync(folder, { recursive: true });
});
const saved = (job: string) => {
  const at = join(folder, job, "annotations");
  return readdirSync(at)
    .sort()
    .map((f) => JSON.parse(readFileSync(join(at, f), "utf8")) as import("../src/jobs.ts").Saved);
};
/** The keys move the marker by a hundredth, and a file is a little longer than its last picture. */
const about = (got: number[], want: number[]) =>
  got.forEach((v, n) => assert.ok(Math.abs(v - want[n]) < 0.03, `${got} is ${want}`));
const near = (got: Region | undefined, want: number[], what: string) => {
  assert.ok(got, `${what}: there is a region`);
  [got.x, got.y, got.width, got.height].forEach((v, n) =>
    assert.ok(Math.abs(v - want[n]) < 0.02, `${what}: ${JSON.stringify(got)} is ${want}`),
  );
};

async function open(job: string, task: string, touch: boolean) {
  const context = await browser.newContext(
      touch
        ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 }
        : { viewport: { width: 1100, height: 900 } },
    ),
    page = await context.newPage(),
    cdp = await context.newCDPSession(page),
    errors: string[] = [];
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await page.goto(link);
  await page.goto(`${new URL("/", link)}?app#/${job}/${task}`);
  await page.getByText("Reading the video").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Play", exact: true, disabled: false }).waitFor();
  const video = page.locator("video"),
    picture = page.locator("div:has(> video)");
  /** From one place in the picture to another, as parts of its size. */
  async function drag(from: [number, number], to: [number, number]) {
    await picture.scrollIntoViewIfNeeded();
    const b = required(await picture.boundingBox()),
      at = (n: number) => ({
        x: b.x + (from[0] + (to[0] - from[0]) * n) * b.width,
        y: b.y + (from[1] + (to[1] - from[1]) * n) * b.height,
      });
    if (!touch) {
      await page.mouse.move(at(0).x, at(0).y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) await page.mouse.move(at(i / 8).x, at(i / 8).y);
      return page.mouse.up();
    }
    const send = (type: "touchStart" | "touchMove" | "touchEnd", n?: number) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: n === undefined ? [] : [{ ...at(n), id: 0 }] });
    await send("touchStart", 0);
    for (let i = 1; i <= 8; i++) await send("touchMove", i / 8);
    await send("touchEnd");
  }
  const tap = async (x: number, y: number) => {
    const { width, height } = required(await picture.boundingBox()),
      position = { x: x * width, y: y * height };
    await (touch ? picture.tap({ position }) : picture.click({ position }));
  };
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
  /** Puts the marker somewhere, with the keys of the waveform. */
  async function go(seconds: number) {
    const canvas = page.locator("canvas[role]");
    await button("Show all").click();
    await canvas.press("Home");
    const all = await video.evaluate((v: HTMLVideoElement) => v.duration);
    await canvas.evaluate((c) => c.focus());
    for (let n = Math.round((seconds / all) * 100); n > 0; n -= n >= 10 ? 10 : 1)
      await page.keyboard.press(n >= 10 ? "Shift+ArrowRight" : "ArrowRight");
  }
  const close = async () => {
    await context.close();
    assert.deepEqual(errors, []);
  };
  return { page, video, picture, drag, tap, button, go, close };
}

for (const hand of ["mouse", "finger"])
  test(`parts and regions of a video, by ${hand}`, { timeout: 60_000 }, async () => {
    const { page, video, picture, drag, tap, button, go, close } = await open(hand, "f1", hand === "finger");
    const box = page.getByRole("button", { name: /^Region of/ });
    const { width, height } = required(await picture.boundingBox());
    assert.ok(Math.abs(width / height - 16 / 9) < 0.02, "the picture has the shape of the video");
    assert.ok(
      await page.getByRole("button", { name: /^Look of the waveform/ }).isVisible(),
      "its sound has a waveform",
    );

    // A region first. It waits for its part, and nothing can be saved without one.
    await go(1.2);
    await drag([0.2, 0.3], [0.5, 0.7]);
    await page.getByText(/^The region belongs to a part that begins at 0:01.20/).waitFor();
    assert.equal(await button(/Finish the part you selected a region for/).isDisabled(), true);
    await button("Mark from 0:01.20 to here").click();
    assert.equal(await page.getByLabel("Section 1", { exact: true }).count(), 0, "a part without a length is none");
    await go(3);
    await button("Mark from 0:01.20 to here").click();
    await button("Red").click();
    await page.getByLabel("Start of section 1").waitFor();

    // It can be moved and its corners too. The rest of it stays.
    await drag([0.35, 0.5], [0.45, 0.6]);
    await drag([0.6, 0.8], [0.7, 0.9]);
    if (process.env.SHOTS)
      await page.screenshot({
        path: join(process.env.SHOTS, `video-${hand}.png`),
        fullPage: true,
      });
    // It is on the screen only while its part is.
    assert.equal(await box.count(), 1);
    await go(4.8);
    await box.waitFor({ state: "detached" });

    // A second one, drawn while the first one is elsewhere, and discarded. Then one without a region.
    await drag([0.1, 0.1], [0.3, 0.3]);
    await button("Discard").click();
    assert.equal(await box.count(), 0);
    await go(2.4);
    await button("Mark from here").click();
    await go(4.8);
    await button("Mark from 0:02.40 to here").click();
    await button("Blue").click();

    // A tap on a region chooses its part. Beside it, a tap plays and stops.
    await go(2.7);
    await tap(0.5, 0.6);
    assert.equal(await button("Red").getAttribute("aria-pressed"), "true");
    await tap(0.05, 0.95);
    await button("Pause").waitFor();
    assert.equal(await video.evaluate((v: HTMLVideoElement) => v.paused), false);
    await tap(0.05, 0.05);
    await button("Play").waitFor();

    // One part plays from its start to its end, and stops there with its region on the screen.
    await button("Play section 1").click();
    await button("Pause").waitFor();
    await button("Play").waitFor();
    assert.ok(Math.abs((await video.evaluate((v: HTMLVideoElement) => v.currentTime)) - 3) < 0.03);
    assert.equal(await box.count(), 1);

    // What is not saved yet is there after a reload, with its region.
    await page.reload();
    await page.getByText("Reading the video").waitFor({ state: "detached" });
    await button("Play section 1").click();
    await box.waitFor();
    await button("Save and continue").click();
    await page.getByText("Nothing to annotate now.").waitFor();
    await page.waitForFunction(() => !document.querySelector("header")?.textContent?.includes("Saving"));
    const [red, blue] = required(saved(hand).at(-1)).values.shapes as Section[];
    about([red.from, red.to], [1.2, 3]);
    about([blue.from, blue.to], [2.4, 4.8]);
    assert.deepEqual([red.values.colour, blue.values.colour, blue.region], ["red", "blue", undefined]);
    near(red.region, [0.3, 0.4, 0.4, 0.5], "moved, then larger");
    await close();
  });

test("a region with the keyboard, added to a part and taken away", { timeout: 60_000 }, async () => {
  const { page, button, go, close } = await open("mouse", "f1", false);
  // The annotation from above is there. Its second part gets a region.
  await page.getByLabel("Section 2", { exact: true }).getByRole("button", { name: "Blue" }).click();
  await button("Add a region (optional)").click();
  const box = page.getByRole("button", { name: "Region of section 2" });
  await box.press("ArrowRight");
  await box.press("Shift+ArrowDown");
  const style = await box.evaluate((e) => [e.style.left, e.style.top, e.style.width, e.style.height].map(parseFloat));
  assert.deepEqual(
    style.map((v) => Math.round(v)),
    [26, 25, 50, 51],
  );
  await box.press("Delete");
  await box.waitFor({ state: "detached" });
  await button("Add a region (optional)").click();
  await button("Remove the region").click();
  await box.waitFor({ state: "detached" });
  await go(1);
  await close();
});

test("a silent video has a timeline, and no regions unless the job asks for them", { timeout: 60_000 }, async () => {
  const { page, picture, drag, button, go, close } = await open("silent", "one", true);
  await page.getByText("It has no sound that can be shown here").waitFor();
  const { width, height } = required(await picture.boundingBox());
  assert.ok(Math.abs(width / height - 9 / 16) < 0.02 && height < 844 * 0.61, "all of a tall picture is on the screen");
  await drag([0.2, 0.2], [0.8, 0.5]);
  assert.equal(await page.getByRole("button", { name: /^Region of/ }).count(), 0);
  assert.ok(await button("Play").isVisible(), "a drag is no tap");
  await go(1);
  await button("Mark from here").tap();
  await go(2);
  await button(/^Mark from 0:01/).tap();
  await button("Save and continue").tap();
  await page.getByText("Nothing to annotate now.").waitFor();
  await page.waitForFunction(() => !document.querySelector("header")?.textContent?.includes("Saving"));
  const [{ from, to, ...rest }] = saved("silent")[0].values.parts as Section[];
  about([from, to], [1, 2]);
  assert.deepEqual(rest, { values: {}, written: {} });
  await close();
});

test("a video plays before the rest of it has come", { timeout: 60_000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } }),
    page = await context.newPage(),
    errors: string[] = [];
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  let open!: () => void,
    asked = 0;
  const gate = new Promise<void>((done) => (open = done));
  // The whole file, and the tasks after this one, are slow to come. Once, the line breaks.
  await page.route(/\/media\/0/, async (route) => {
    if ((await route.request().allHeaders()).range) return route.continue();
    if (!asked++) return route.abort();
    await gate;
    await route.continue();
  });
  await page.route(/ahead=10/, (route) => gate.then(() => route.continue()));
  await page.goto(link);
  await page.goto(`${new URL("/", link)}?app#/early/f1`);
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true }),
    canvas = page.locator("canvas[role]"),
    video = page.locator("video"),
    look = () => video.evaluate((v: HTMLVideoElement) => ({ at: v.currentTime, src: v.src, ready: v.readyState }));
  await page.getByText("Getting the waveform").waitFor();
  await button("Play").click();
  await page.waitForFunction(
    () =>
      (
        document.querySelector("video") ??
        (() => {
          throw Error("Missing browser fixture");
        })()
      ).currentTime > 0.5,
  );
  await button("Pause").click();
  // A part and its place on the screen are not lost when the waveform comes.
  await button("Mark from here").click();
  await canvas.press("Shift+ArrowRight");
  await button(/^Mark from 0:0.* to here/).click();
  await button("Zoom in").click();
  await page.waitForFunction(
    () =>
      !(
        document.querySelector("canvas") ??
        (() => {
          throw Error("Missing browser fixture");
        })()
      ).dataset.moving,
  );
  const view = await canvas.getAttribute("data-view"),
    before = await look();
  assert.match(before.src, /\/api\/v2\//);
  open();
  await page.getByText("Getting the waveform").waitFor({ state: "detached" });
  await page.waitForFunction(() =>
    (
      document.querySelector("video") ??
      (() => {
        throw Error("Missing browser fixture");
      })()
    ).src.startsWith("blob:"),
  );
  await page.waitForFunction(() => !document.querySelector("video ~ canvas"));
  await page.waitForFunction(
    () =>
      (
        document.querySelector("canvas") ??
        (() => {
          throw Error("Missing browser fixture");
        })()
      ).dataset.heard,
  );
  const after = await look();
  assert.ok(asked > 1, "it asked again");
  assert.ok(Math.abs(after.at - before.at) < 0.01 && after.ready >= 2, "the same picture");
  assert.equal(await canvas.getAttribute("data-view"), view);
  assert.equal(await page.getByLabel("Section 1", { exact: true }).count(), 1);
  assert.ok(await button(/^Look of the waveform/).isVisible());
  await button("Play section 1").click();
  await button("Pause").waitFor();
  await button("Play").waitFor();
  await context.close();
  assert.deepEqual(errors, []);
});

test("a very large video plays from the server and is not downloaded", { timeout: 60_000 }, async () => {
  const at = join(folder, "large");
  mkdirSync(join(at, "media"), { recursive: true });
  cpSync(new URL("../fixture/film/media/shapes.webm", import.meta.url), join(at, "media/a.webm"));
  truncateSync(join(at, "media/a.webm"), 61 << 20);
  const { sha256: _, ...media } = required(required(film.tasks)[0].media)[0];
  writeFileSync(
    join(at, "job.json"),
    JSON.stringify({ ...film, id: "large", tasks: [{ id: "one", media: [{ ...media, file: "media/a.webm" }] }] }),
  );
  const { page, video, drag, button, close } = await open("large", "one", true);
  await page.getByText("or is too large for that").waitFor();
  assert.match(await video.evaluate((v: HTMLVideoElement) => v.src), /\/api\/v2\/jobs\/large\//);
  await drag([0.2, 0.2], [0.8, 0.5]);
  await button("Play").tap();
  await page.waitForFunction(
    () =>
      (
        document.querySelector("video") ??
        (() => {
          throw Error("Missing browser fixture");
        })()
      ).currentTime > 0.5,
  );
  await button("Pause").tap();
  await button(/^Mark from 0:00.00/).tap();
  await page.getByRole("button", { name: "Region of section 1" }).waitFor();
  await close();
});

test("a very large MP4 has its waveform, from its sound alone", { timeout: 60_000 }, async () => {
  const at = join(folder, "larger");
  mkdirSync(join(at, "media"), { recursive: true });
  const small = readFileSync(new URL("recording/film.mp4", import.meta.url)),
    rest = Buffer.alloc(8);
  rest.writeUInt32BE(61 << 20);
  rest.write("free", 4);
  writeFileSync(join(at, "media/a.mp4"), Buffer.concat([small, rest]));
  truncateSync(join(at, "media/a.mp4"), small.length + (61 << 20));
  const media = [{ type: "video", file: "media/a.mp4" }];
  writeFileSync(join(at, "job.json"), JSON.stringify({ ...film, id: "larger", tasks: [{ id: "one", media }] }));
  const { page, video, close } = await open("larger", "one", true);
  await page.locator("canvas[data-heard]").first().waitFor();
  assert.equal(await page.getByText("or is too large for that").count(), 0);
  assert.match(await video.evaluate((v: HTMLVideoElement) => v.src), /\/api\/v2\/jobs\/larger\//);
  await close();
});

test("the format: what a job may ask for, and what an annotation may say", () => {
  const job = (field: object, ...types: string[]) => ({
    id: "a",
    title: "A",
    fields: [{ key: "p", ask: "?", type: "sections", ...field }],
    tasks: [{ id: "t", media: types.map((type) => ({ type, file: "a" })) }],
  });
  assert.deepEqual(mistakes(job({}, "video")), []);
  assert.deepEqual(mistakes(job({ regions: true }, "audio", "video")), []);
  assert.match(mistakes(job({ regions: true }, "audio"))[0], /has no video/);
  assert.match(mistakes(job({}, "image"))[0], /has no recording or video/);
  assert.match(mistakes(job({ type: "text", regions: true }, "video"))[0], /only sections can have/);

  const fields = (regions?: boolean): Field[] => [{ key: "p", ask: "?", type: "sections", regions }],
    task: Task = { id: "t" };
  const say = (region: unknown, regions = true) =>
    accept({ fields: fields(regions) }, task, { values: { p: [{ from: 0, to: 1, region }] } }).values.p as Section[];
  const whole = { x: 0, y: 0, width: 1, height: 1 };
  assert.deepEqual(say(whole)[0].region, whole);
  assert.ok(!("region" in say(undefined)[0]), "it is optional");
  assert.ok(!("region" in say(whole, false)[0]), "nobody asked for it");
  for (const bad of [
    { ...whole, x: 0.5 },
    { ...whole, width: 0 },
    { ...whole, y: -0.1 },
    { ...whole, height: "1" },
    { x: 0, y: 0 },
    7,
  ])
    assert.throws(() => say(bad), /region/, JSON.stringify(bad));
  const said = { values: { p: say(whole) }, written: {} };
  assert.deepEqual((refit(fields(true), task, said).values.p as Section[])[0].region, whole);
  assert.ok(!("region" in (refit(fields(), task, said).values.p as Section[])[0]));
});

await finish();
