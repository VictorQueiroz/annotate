declare global {
  interface Window {
    asked: number;
    unknown?: number;
    seen: number[];
    sound: AudioContext;
  }
}
import { required } from "../src/required.ts";
// The notes in a recording, in a browser: they are found where the person looks, and nowhere else.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { suite } from "./suite.ts";
import { chromium } from "playwright";

const folder = mkdtempSync(join(tmpdir(), "annotate-notes-")),
  jobs = join(folder, "notes"),
  rate = 16_000;
/** One channel, 16 bits. */
function wav(name: string, seconds: number, at: (s: number, i: number) => number) {
  const count = seconds * rate,
    out = Buffer.alloc(44 + count * 2);
  out.write("RIFF", 0);
  out.writeUInt32LE(36 + count * 2, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) out.writeInt16LE(Math.round(at(i / rate, i) * 20_000), 44 + i * 2);
  writeFileSync(join(jobs, name), out);
}
mkdirSync(jobs);
const TUNE = [57, 60, 64, 69]; // A3 C4 E4 A4, a second each
wav("tune.wav", 600, (s) => {
  const f = 440 * 2 ** ((TUNE[Math.floor(s) % 4] - 69) / 12),
    t = s % 1;
  return Math.exp(-2 * t) * [1, 2, 3, 4].reduce((sum, h) => sum + (0.4 / h) * Math.sin(2 * Math.PI * f * h * t), 0);
});
let seed = 1;
wav("noise.wav", 8, () => ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5) * 0.6);
writeFileSync(
  join(jobs, "job.json"),
  JSON.stringify({
    id: "notes",
    title: "Notes",
    fields: [{ key: "ok", ask: "Fine?", type: "choice", options: [{ value: "yes", label: "Yes" }] }],
    tasks: ["tune", "noise"].map((id) => ({ id, media: [{ type: "audio", file: `${id}.wav` }] })),
  }),
);
const server = spawn(
  process.execPath,
  [join(import.meta.dirname, "../dist/cli.js"), "serve", "--local", "--folder", folder, "--port", "5184"],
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

async function open(task: string, workers = true, before?: () => void) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } }),
    errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await page.addInitScript((workers) => {
    if (!workers) {
      Object.assign(window, { Worker: undefined });
      return;
    }
    // How many parts the page asks notes for.
    const post = Worker.prototype.postMessage as (...a: unknown[]) => void;
    Object.assign(window, { asked: 0 });
    Worker.prototype.postMessage = function (this: Worker, ...a: unknown[]) {
      if ((a[0] as { job?: string }).job === "notes") window.asked++;
      post.apply(this, a);
    };
  }, workers);
  if (before) await page.addInitScript(before);
  await page.goto(link);
  await page.goto(`${new URL("/", link)}?app#/notes/${task}`);
  await page.locator("canvas[data-view]").waitFor();
  const canvas = page.locator("canvas"),
    button = (name: string | RegExp) => page.getByRole("button", { name }),
    data = (name: string) => canvas.getAttribute(`data-${name}`),
    done = () => page.locator("canvas[data-moving=''][data-heard=yes]").waitFor(),
    asked = () => page.evaluate(() => window.asked as number),
    zoom = async (times: number) => {
      await canvas.focus();
      for (let i = 0; i < times; i++) await page.keyboard.press("+");
    };
  return { page, canvas, button, data, done, asked, zoom, errors };
}

test("notes are found only where the person looks", { timeout: 60_000 }, async () => {
  const { page, canvas, button, data, done, asked, zoom, errors } = await open("tune");
  await page.waitForTimeout(500);
  assert.equal(await asked(), 0, "nothing in ten minutes at once");
  assert.equal(await button("Show notes").isVisible(), false);

  await zoom(6); // 9 seconds
  await done();
  const [from] = required(await data("view"))
      .split(" ")
      .map(Number),
    names = required(await data("notes")).split(" "),
    want = ["A3", "C4", "E4", "A4"];
  assert.ok(names.length >= 8 && names.length <= 11, names.join(" "));
  const first = want.indexOf(names[0]);
  assert.equal(first, Math.floor(from) % 4);
  names.forEach((n, i) => assert.equal(n, want[(first + i) % 4]));
  await page.waitForTimeout(300);
  const near = await asked();
  assert.ok(near <= 8, `${near} parts, not all 150`);

  // Two minutes begin, and the person goes elsewhere at once.
  await button("Show notes").click();
  await page.locator("canvas[data-notes='']").waitFor();
  await canvas.focus();
  await page.keyboard.press("0");
  await zoom(3); // 75 seconds, which are 20 parts
  await page.locator("canvas[data-moving='']").waitFor();
  assert.equal(await asked(), near, "nothing while they are not shown");
  const left = await page.evaluate(async () => {
    const c =
        document.querySelector("canvas") ??
        (() => {
          throw Error("Missing browser fixture");
        })(),
      began = window.asked;
    (
      document.querySelector<HTMLElement>("[aria-label='Show notes']") ??
      (() => {
        throw Error("Missing browser fixture");
      })()
    ).click();
    while (window.asked < began + 3) await new Promise((next) => setTimeout(next, 1));
    const some = window.asked - began;
    for (let i = 0; i < 9; i++)
      c.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, ctrlKey: true, cancelable: true }));
    c.dispatchEvent(new WheelEvent("wheel", { deltaX: 60_000, cancelable: true }));
    return some;
  });
  await page.waitForTimeout(100);
  await done();
  assert.ok((await data("notes")) !== "", "the new place has its notes");
  await page.waitForTimeout(300);
  const more = (await asked()) - near - left;
  assert.ok(more <= 6, `${more} more parts, and the old place was given up after ${left}`);
  assert.deepEqual(errors, []);
  await page.close();
});

test("without music there is nothing to see", { timeout: 30_000 }, async () => {
  const { page, button, data, done, asked, errors } = await open("noise");
  await done();
  assert.ok((await asked()) >= 2);
  assert.equal(await data("notes"), "");
  assert.equal(await button("Show notes").isVisible(), false);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a browser without workers shows the same", { timeout: 60_000 }, async () => {
  const { page, data, done, zoom, errors } = await open("tune", false);
  await zoom(6);
  await done();
  assert.match(required(await data("notes")), /A3 C4 E4 A4/);
  assert.deepEqual(errors, []);
  await page.close();
});

test("Play works from the first moment on", { timeout: 60_000 }, async () => {
  // Not in a browser that has started its part for sound before.
  const fresh = await chromium.launch({ channel: "chromium" });
  try {
    const page = await fresh.newPage();
    await page.goto(link);
    await page.goto(`${new URL("/", link)}?app#/notes/noise`);
    await page.reload();
    await page.getByRole("button", { name: /^Play$/ }).click();
    await page.waitForTimeout(1800);
    await page.getByRole("button", { name: /^Pause$/ }).waitFor({ timeout: 100 });
    const at = await page
      .getByText(/^0:0\d\.\d\d$/)
      .first()
      .innerText();
    assert.ok(+at.split(":")[1] > 0.5, at);
  } finally {
    await fresh.close();
  }
});

test("after a jump the marker waits for the sound, and never goes back", { timeout: 60_000 }, async () => {
  // How long the sound takes to the loudspeaker: always the same, or only known a moment after it began.
  for (const late of [false, true]) {
    const { page, canvas, button, errors } = await open("tune", true, () => {
      Object.defineProperty(AudioContext.prototype, "outputLatency", {
        get: () => (performance.now() < (window.unknown ?? 0) ? 0 : 0.27),
      });
    });
    await button(/^Play$/).click();
    await button(/^Pause$/).waitFor();
    await page.waitForTimeout(900);
    const box = required(await canvas.boundingBox());
    for (const part of [0.6, 0.3]) {
      await page.evaluate((late) => {
        const w = window,
          time =
            [...document.querySelectorAll("span")].find((e) => /^\d+:\d\d\.\d\d$/.test(e.textContent)) ??
            (() => {
              throw Error("Missing browser fixture");
            })();
        w.seen = [];
        (
          document.querySelector("canvas") ??
          (() => {
            throw Error("Missing browser fixture");
          })()
        ).addEventListener(
          "pointerup",
          () => {
            if (late) w.unknown = performance.now() + 150;
            const look = () => {
              const [m, s] = time.textContent.split(":");
              w.seen.push(+m * 60 + +s);
              if (w.seen.length < 70) requestAnimationFrame(look);
            };
            requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(look)));
          },
          { once: true },
        );
      }, late);
      await page.mouse.click(box.x + part * box.width, box.y + 80);
      await page.waitForFunction(() => window.seen.length >= 70);
      const seen = (await page.evaluate(() => window.seen)) as number[],
        back = seen.filter((s, i) => i && s < seen[i - 1] - 0.001).length;
      assert.ok(Math.abs(seen[0] - part * 600) < 3, `it is there at once: ${seen[0]}`);
      assert.equal(back, 0, `it went back ${back} times, ${late ? "late" : "steady"}: ${seen.join(" ")}`);
      assert.ok(required(seen.at(-1)) > seen[0] + 0.4, "and then it goes on");
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test(
  "when the system takes the sound away, the page asks for it back once, and then says so",
  { timeout: 60_000 },
  async () => {
    const { page, button, errors } = await open("tune", true, () => {
      const Real = AudioContext;
      window.AudioContext = class extends Real {
        constructor() {
          super();
          window.sound = this;
        }
      };
    });
    const suspend = () => page.evaluate(() => window.sound.suspend()),
      marker = async () =>
        +(
          await page
            .getByText(/^0:0\d\.\d\d$/)
            .first()
            .innerText()
        ).split(":")[1];
    await button(/^Play$/).click();
    await button(/^Pause$/).waitFor();
    await page.waitForTimeout(600);
    await suspend();
    const was = await marker();
    await page.waitForTimeout(700);
    assert.ok((await marker()) > was + 0.2, "it goes on");
    await button(/^Pause$/).waitFor();
    // Twice within a second means that it is gone. On a busy computer, the first time may be longer ago than that.
    for (let n = 0; n < 20 && !(await button(/^Play$/).isVisible()); n++) {
      await suspend();
      await page.waitForTimeout(100);
    }
    await button(/^Play$/).waitFor({ timeout: 2000 });
    const stood = await marker();
    await button(/^Play$/).click();
    await page.waitForTimeout(700);
    assert.ok((await marker()) > stood + 0.2, "and Play goes on from there");
    assert.deepEqual(errors, []);
    await page.close();
  },
);

test("the looks change the picture, and are remembered", { timeout: 60_000 }, async () => {
  const { page, button, zoom, errors } = await open("tune");
  await zoom(5);
  const seen = new Map<string, Buffer>();
  for (const name of ["smooth", "bars", "exact", "smooth"]) {
    await button(/^Look of the waveform/).click();
    await button(`Look of the waveform: ${name}`).waitFor();
    const canvas = page.locator(`canvas[data-moving=''][data-heard=yes][data-look="${name}"]`);
    const picture = await canvas.screenshot();
    const previous = seen.get(name);
    if (previous) assert.ok(picture.equals(previous), "returning to the same look restores the picture");
    seen.set(name, picture);
  }
  assert.equal(
    new Set([...seen.values()].map((picture) => picture.toString("base64"))).size,
    3,
    "three distinct looks",
  );
  await page.reload();
  await button("Look of the waveform: smooth").waitFor();
  assert.deepEqual(errors, []);
  await page.close();
});

await finish();
