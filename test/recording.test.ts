import { required } from "../src/required.ts";
// Does everything in recording/scenarios.json in a browser: with a mouse on a wide page, and with a finger on a phone.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { chromium } from "playwright";

type Place = [x: number, where: "wave" | "ruler" | "map"];
type Range = [least: number, most: number];
interface State {
  view: Range;
  sections: Range[];
  playing: boolean;
  moving: boolean;
  marker: number;
  lost: number;
  pictures: number;
}
interface Expected {
  view?: [Range, Range];
  span?: Range;
  sections?: [Range, Range][];
  playing?: boolean;
  marker?: Range;
  lost?: number;
  pictures?: Range;
}
interface Step {
  tap?: string;
  key?: string;
  press?: Place;
  move?: Place;
  release?: true;
  drag?: [Place, Place];
  scroll?: [number, number];
  pinch?: number;
  at?: number;
  expect?: Expected;
  still?: number;
  reload?: true;
  resize?: number;
}
const read = (name: string) => readFileSync(new URL(`recording/${name}`, import.meta.url), "utf8"),
  probe = read("probe.js"),
  { scenarios } = JSON.parse(read("scenarios.json")) as {
    scenarios: { name: string; only?: "mouse"; steps: Step[] }[];
  };

const folder = mkdtempSync(join(tmpdir(), "annotate-recording-"));
cpSync(new URL("../fixture", import.meta.url), folder, { recursive: true });
const server = spawn(
  process.execPath,
  [join(import.meta.dirname, "../dist/cli.js"), "serve", "--local", "--folder", folder, "--port", "5183"],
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
after(async () => {
  await browser.close();
  await new Promise((done) => (server.once("exit", done), server.kill()));
  rmSync(folder, { recursive: true });
});

const within = (n: number, [least, most]: Range) => n >= least - 1e-3 && n <= most + 1e-3;
const fits = (s: State, e: Expected) =>
  !s.moving &&
  (!e.marker || within(s.marker, e.marker)) &&
  (e.lost === undefined || e.lost === s.lost) &&
  (!e.pictures || within(s.pictures, e.pictures)) &&
  (!e.view || e.view.every((r, i) => within(s.view[i], r))) &&
  (!e.span || within(s.view[1] - s.view[0], e.span)) &&
  (!e.sections ||
    (e.sections.length === s.sections.length &&
      e.sections.every((want, n) => want.every((r, i) => within(s.sections[n][i], r))))) &&
  (e.playing === undefined || e.playing === s.playing);
const pause = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));

const by = (hand: "mouse" | "finger") => async (t: TestContext) => {
  const touch = hand === "finger";
  // Software graphics on hosted macOS can take longer than the entire
  // six-second clip to dispatch a gesture. Slow the actual buffer and its
  // media clock together. Linux and local runs exercise full speed and 3x.
  const software = process.env.GITHUB_ACTIONS && process.platform === "darwin";
  const deviceScaleFactor = software ? 1 : 3;
  const rate = software ? 0.4 : 1;
  const context = await browser.newContext(
    touch
      ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor }
      : { viewport: { width: 1100, height: 800 } },
  );
  if (rate !== 1)
    await context.addInitScript((speed) => {
      window.AudioContext = class extends AudioContext {
        override get currentTime() {
          return super.currentTime * speed;
        }
        override get outputLatency() {
          return super.outputLatency * speed;
        }
        override createBufferSource() {
          const source = super.createBufferSource();
          source.playbackRate.value = speed;
          return source;
        }
      };
    }, rate);
  const page = await context.newPage(),
    cdp = await context.newCDPSession(page),
    errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  const ask = <T>(what: string) => page.evaluate(`(() => { ${probe}; return probe.${what}; })()`) as Promise<T>;
  const state = async () => {
    for (let i = 0; i < 100; i++) {
      const s = await ask<State | null>("state()").catch(() => null); // while it loads again
      if (s) return s;
      await pause(0.05);
    }
    throw new Error("the recording did not come");
  };
  const box = async (name = "") => {
    const b = await ask<{ x: number; y: number; width: number; height: number } | null>(
      `place(${JSON.stringify(name)})`,
    );
    assert.ok(b, `there is no “${name}”`);
    return b;
  };
  const point = async ([x, where]: Place) => {
    const b = await box();
    return { x: b.x + x * b.width, y: b.y + { ruler: 8, wave: 80, map: b.height - 10 }[where] };
  };
  const fingers = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: { x: number; y: number }[]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: touchPoints.map((p, id) => ({ ...p, id })) });
  let last = { x: 0, y: 0 },
    full = 0;
  const press = async (to: Place) => {
    last = await point(to);
    if (touch) return fingers("touchStart", [last]);
    await page.mouse.move(last.x, last.y);
    await page.mouse.down();
  };
  const move = async (to: Place) => {
    const from = last;
    last = await point(to);
    for (let i = 1; i <= 8; i++) {
      const p = { x: from.x + ((last.x - from.x) * i) / 8, y: from.y + ((last.y - from.y) * i) / 8 };
      await (touch ? fingers("touchMove", [p]) : page.mouse.move(p.x, p.y));
    }
  };
  const release = () => (touch ? fingers("touchEnd", []) : page.mouse.up());

  const settled = async () => {
    let s = await state();
    for (let i = 0; s.moving; i++) {
      assert.ok(i < 100, "the view comes to rest");
      await pause(0.03);
      s = await state();
    }
    return s;
  };
  async function step(s: Step) {
    // A hand aims at what it sees, so it waits until that stands still.
    if (s.press || s.drag || s.scroll || s.pinch || s.reload) await settled();
    if (!s.expect && !s.still) await ask("count()");
    if (s.resize) {
      const { width, height } = required(page.viewportSize());
      full ||= width;
      await page.setViewportSize({ width: Math.round(full * s.resize), height });
    }
    if (s.reload) {
      const before = await state();
      await page.reload();
      const after = await settled();
      if (!before.playing) assert.deepEqual([after.view, after.marker], [before.view, before.marker], "as it was");
    }
    if (s.tap) {
      const b = await box(s.tap),
        [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
      await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    }
    if (s.key) {
      await ask("focus()");
      await page.keyboard.press(s.key);
    }
    if (s.press) await press(s.press);
    if (s.move) await move(s.move);
    if (s.release) await release();
    if (s.drag) {
      await press(s.drag[0]);
      await move(s.drag[1]);
      await release();
    }
    if (s.scroll) {
      const p = await point([0.5, "wave"]);
      await page.mouse.move(p.x, p.y);
      await page.mouse.wheel(...s.scroll);
    }
    if (s.pinch) {
      const p = await point([required(s.at), "wave"]);
      if (touch)
        for (const [type, apart] of [
          ["touchStart", 30],
          ["touchMove", 45],
          ["touchMove", 30 * s.pinch],
          ["touchEnd", 0],
        ] as const)
          await fingers(type, apart ? [-1, 1].map((side) => ({ x: p.x + side * apart, y: p.y })) : []);
      else {
        await page.mouse.move(p.x, p.y);
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, -100 * Math.log(s.pinch));
        await page.keyboard.up("Control");
      }
    }
    if (s.expect) {
      const end = Date.now() + 5000 / rate;
      let now = await state();
      while (!fits(now, s.expect)) {
        assert.ok(Date.now() < end, `expected ${JSON.stringify(s.expect)}, it is ${JSON.stringify(now)}`);
        await pause(0.03);
        now = await state();
      }
    }
    if (s.still) {
      await pause(0.1);
      const before = await state();
      for (const end = Date.now() + s.still * 1000; Date.now() < end; await pause(0.05))
        assert.deepEqual((await state()).view, before.view, "the view stays");
    }
  }

  await page.goto(link);
  await page.goto(`${new URL("/", link)}?app#/sounds/s1`);
  for (const { name, only, steps } of scenarios) {
    if (touch && only === "mouse") continue;
    await t.test(name, async () => {
      await state();
      await ask("reset()").catch(() => {}); // the page goes away under it
      await pause(0.1);
      assert.deepEqual((await state()).sections, []);
      for (const [n, s] of steps.entries())
        await step(s).catch(async (e: Error) => {
          await release().catch(() => {});
          throw new Error(`step ${n + 1}, ${JSON.stringify(s)}: ${e.message}`);
        });
    });
  }
  await context.close();
  assert.deepEqual(errors, []);
};
// Keep both input profiles, but avoid competing for software rendering time
// while the short playback fixture advances.
await test("a recording", { timeout: 360_000 }, async (t) => {
  await t.test("by mouse", by("mouse"));
  await t.test("by finger", by("finger"));
});
