import { required } from "../src/required.ts";
// Whose a finger is on the waveform: the page's, which scrolls, or the waveform's. In a browser that sees a phone.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { suite } from "./suite.ts";
import { chromium } from "playwright";

const folder = mkdtempSync(join(tmpdir(), "annotate-touch-"));
cpSync(new URL("../fixture", import.meta.url), folder, { recursive: true });
const server = spawn(
  process.execPath,
  [join(import.meta.dirname, "../dist/cli.js"), "serve", "--local", "--folder", folder, "--port", "5189"],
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

async function open() {
  const context = await browser.newContext({
      viewport: { width: 390, height: 440 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 3,
    }),
    page = await context.newPage(),
    cdp = await context.newCDPSession(page);
  await page.goto(link);
  await page.goto(`${new URL("/", link)}?app#/sounds/s1`);
  await page.locator("canvas[data-heard]").waitFor();
  await page.locator("canvas").evaluate((c) => c.scrollIntoView({ block: "center" }));
  const wait = (ms: number) => page.waitForTimeout(ms);
  const box = required(await page.locator("canvas").boundingBox());
  /** Goes through points, each as a part of the width and pixels from the top. `hold` is the rest before the first move. */
  async function finger(points: [number, number][], hold = 0) {
    const at = ([x, y]: [number, number]) => ({ x: box.x + x * box.width, y: box.y + y, id: 0 });
    let last = at(points[0]);
    const send = (type: "touchStart" | "touchMove" | "touchEnd", p?: typeof last) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [p] : [] });
    await send("touchStart", last);
    await wait(hold);
    for (const next of points.slice(1).map(at)) {
      for (let i = 1; i <= 8; i++) {
        await send("touchMove", {
          ...next,
          x: last.x + ((next.x - last.x) * i) / 8,
          y: last.y + ((next.y - last.y) * i) / 8,
        });
        await wait(12);
      }
      last = next;
    }
    await send("touchEnd");
    await wait(300);
  }
  const scrolled = () => page.evaluate(() => scrollY),
    ends = () =>
      page.evaluate(() =>
        ["Start", "End"].map(
          (e) => document.querySelector<HTMLInputElement>(`[aria-label="${e} of section 1"]`)?.value,
        ),
      );
  return { page, finger, scrolled, ends, close: () => context.close() };
}

test("a finger on an edge never scrolls the page", { timeout: 60_000 }, async () => {
  const { finger, scrolled, ends, close } = await open();
  await finger([[0.3, 80], [0.6, 80]]); // prettier-ignore
  const drawn = await ends(),
    was = await scrolled();
  assert.ok(was > 0, "there is room to scroll both ways");
  assert.ok(drawn[0] && drawn[1]);
  for (const hold of [0, 700]) {
    const before = await ends();
    // Up and down first, then to the side, and up and down again.
    await finger([[hold ? 0.7 : 0.6, 80], [hold ? 0.7 : 0.6, 140], [hold ? 0.8 : 0.7, 140], [hold ? 0.8 : 0.7, 20]], hold); // prettier-ignore
    assert.equal(await scrolled(), was, `held for ${hold} ms`);
    const now = await ends();
    assert.equal(now[0], drawn[0]);
    assert.notEqual(now[1], before[1], "the edge has moved");
  }
  await close();
});

test("elsewhere the first direction decides", { timeout: 60_000 }, async () => {
  const { finger, scrolled, ends, close } = await open();
  const was = await scrolled();
  await finger([[0.5, 110], [0.5, 50]]); // prettier-ignore
  const now = await scrolled();
  assert.ok(now > was + 20, `up scrolls the page: ${was} to ${now}`);
  assert.equal((await ends())[0], undefined, "and draws nothing");
  await close();
});

test(
  "drawing goes on when the finger leaves its line, and a finger that rested draws",
  { timeout: 60_000 },
  async () => {
    for (const hold of [0, 700]) {
      const { finger, scrolled, ends, close } = await open();
      const was = await scrolled();
      await finger(hold ? [[0.3, 80], [0.31, 120], [0.6, 40]] : [[0.3, 80], [0.5, 80], [0.6, 20], [0.6, 140]], hold); // prettier-ignore
      assert.equal(await scrolled(), was, `held for ${hold} ms`);
      assert.ok((await ends())[1], "a section is there");
      await close();
    }
  },
);

test("a finger may have any number", { timeout: 60_000 }, async () => {
  for (const id of [-1_840_700_270, -1, 4_000_000]) {
    const { page, ends, close } = await open();
    await page.locator("canvas").evaluate((c, id) => {
      const { left, top, width } = c.getBoundingClientRect();
      for (const [type, x] of [
        ["touchstart", 0.3],
        ["touchmove", 0.4],
        ["touchmove", 0.6],
        ["touchend", 0.6],
      ] as const) {
        // prettier-ignore
        const t = new Touch({ identifier: id, target: c, clientX: left + x * width, clientY: top + 80 }),
          on = type === "touchend" ? [] : [t];
        c.dispatchEvent(
          new TouchEvent(type, {
            changedTouches: [t],
            touches: on,
            targetTouches: on,
            cancelable: true,
            bubbles: true,
          }),
        );
      }
    }, id);
    await page.waitForTimeout(200);
    assert.ok((await ends())[1], `finger ${id} draws`);
    await close();
  }
});

for (const api of ["auto", "webgl2", "webgl", "no-instancing"] as const)
  test(`wave GPU draws visible strokes: ${api}`, async (t) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 740 }, hasTouch: true });
    t.after(() => page.close());
    if (api !== "auto")
      await page.addInitScript((api) => {
        Object.defineProperty(navigator, "gpu", { value: undefined });
        if (api !== "webgl2")
          for (const { prototype } of [HTMLCanvasElement, OffscreenCanvas]) {
            prototype.getContext = new Proxy(prototype.getContext, {
              apply(target, canvas, args) {
                return args[0] === "webgl2" ? null : (Reflect.apply(target, canvas, args) as RenderingContext | null);
              },
            });
          }
        if (api === "no-instancing") {
          const proto = WebGLRenderingContext.prototype;
          proto.getExtension = new Proxy(proto.getExtension, {
            apply(target, context, args) {
              return args[0] === "ANGLE_instanced_arrays"
                ? null
                : (Reflect.apply(target, context, args) as object | null);
            },
          });
        }
      }, api);
    await page.goto(link);
    await page.goto(`${new URL("/", link)}?app#/sounds/s1`);
    const canvas = page.locator("canvas[data-view]");
    await canvas.waitFor({ timeout: 8000 });
    const [backend, pixels] = await canvas.evaluate((el) => {
      const c = el as HTMLCanvasElement,
        rgba = (
          c.getContext("2d") ??
          (() => {
            throw Error("Missing browser fixture");
          })()
        ).getImageData(0, 0, c.width, c.height).data;
      return [c.dataset.renderer, rgba.filter((alpha, i) => i % 4 === 3 && alpha > 0).length] as const;
    });
    assert.ok(backend && pixels > 100, JSON.stringify({ backend, pixels }));
    if (api !== "auto") assert.equal(backend, api === "no-instancing" ? "webgl" : api);
  });

test("a lost WebGPU waveform redraws on a fresh WebGL device", async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() => {
    if (!navigator.gpu) return;
    const original = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (options) {
      const device = await original.call(this, options);
      Object.assign(window, { lose: () => device.destroy() });
      return device;
    };
  });
  await page.goto(link);
  await page.goto(`${new URL("/", link)}?app#/sounds/s1`);
  const c = page.locator("canvas[data-view]");
  if ((await c.getAttribute("data-renderer")) !== "webgpu") return t.skip("no WebGPU");
  await page.evaluate(() =>
    (
      (window as Window & { lose?: () => void }).lose ??
      (() => {
        throw Error("Missing browser fixture");
      })()
    )(),
  );
  await page.waitForFunction(() => {
    const c =
      document.querySelector<HTMLCanvasElement>("canvas[data-view]") ??
      (() => {
        throw Error("Missing browser fixture");
      })();
    return (
      c.dataset.renderer?.startsWith("webgl") &&
      (
        c.getContext("2d") ??
        (() => {
          throw Error("Missing browser fixture");
        })()
      )
        .getImageData(0, 0, c.width, c.height)
        .data.some((v, i) => i % 4 === 3 && v > 0)
    );
  });
});

await finish();
