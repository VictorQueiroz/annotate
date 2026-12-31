type MeterWindow = typeof window & { measured: { cpu: number[]; stall: number[]; gpu: number[]; card: string } };
import { required } from "../src/required.ts";
// `npm run profile`: what a long recording costs the page. It looks from outside, so it can measure any version:
// --dist <folder> takes another build. Numbers are milliseconds. "cpu" is all work in one picture, "gpu" is what the
// graphics card says it took, and "stall" is a stretch in which the page could not react to anything.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: a } = parseArgs({
  options: { dist: { type: "string", default: "dist" }, minutes: { type: "string", default: "10" } },
});
const folder = mkdtempSync(join(tmpdir(), "annotate-profile-")),
  at = join(folder, "long"),
  rate = 48_000,
  count = +a.minutes * 60 * rate;
mkdirSync(at);
// Two channels of plucked notes over a little noise.
const wav = Buffer.alloc(44 + count * 4);
wav.write("RIFF", 0);
wav.writeUInt32LE(36 + count * 4, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(2, 22);
wav.writeUInt32LE(rate, 24);
wav.writeUInt32LE(rate * 4, 28);
wav.writeUInt16LE(4, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(count * 4, 40);
const out = new Int16Array(wav.buffer, wav.byteOffset + 44, count * 2);
for (let i = 0; i < count; i++) {
  const beat = Math.floor(i / 24_000),
    t = (i % 24_000) / rate,
    f = 110 * 2 ** ([0, 3, 7, 12, 10, 7, 5, 3][beat % 8] / 12),
    v = Math.exp(-5 * t) * (Math.sin(6.2832 * f * t) + 0.4 * Math.sin(12.566 * f * t)) * 12_000 + Math.random() * 300;
  out[2 * i] = v;
  out[2 * i + 1] = v * 0.7;
}
writeFileSync(join(at, "a.wav"), wav);
const media = [{ type: "audio", file: "a.wav" }];
writeFileSync(
  join(at, "job.json"),
  JSON.stringify({
    id: "long",
    title: "Long",
    fields: [{ key: "s", ask: "Mark", type: "sections" }],
    tasks: [{ id: "a", media }],
  }),
);
const server = spawn(
  process.execPath,
  [join(resolve(a.dist), "cli.js"), "serve", "--local", "--folder", folder, "--port", "5185"],
  { env: { ...process.env, ANNOTATE_HOME: join(folder, ".home") }, stdio: ["ignore", "pipe", "inherit"] },
);
const browser = await chromium.launch({ channel: "chromium", args: ["--enable-webgl-developer-extensions"] });
try {
  const link = await new Promise<string>((done) =>
    server.stdout.on("data", (text) => {
      const found = String(text).match(/http:\S+/)?.[0];
      if (found) done(found.replace(/\/\/[^:/]+/, "//localhost"));
    }),
  );
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
  await page.addInitScript(() => {
    // This benchmark instruments EXT_disjoint_timer_query_webgl2 specifically.
    Object.defineProperty(navigator, "gpu", { value: undefined });
    const m = ((window as MeterWindow).measured = {
      cpu: [] as number[],
      gpu: [] as number[],
      stall: [] as number[],
      card: "",
    });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => m.stall.push(e.duration))).observe({
      type: "longtask",
      buffered: true,
    });
    // All callbacks of one picture get the same time.
    const ask = window.requestAnimationFrame.bind(window);
    let now = 0;
    window.requestAnimationFrame = (work) =>
      ask((t) => {
        const begun = performance.now();
        work(t);
        const took = performance.now() - begun;
        if (t === now) m.cpu[m.cpu.length - 1] += took;
        else m.cpu.push(took);
        now = t;
      });
    const P = WebGL2RenderingContext.prototype,
      draw = P.drawArraysInstanced,
      clear = P.clear;
    let open: WebGLQuery | null = null;
    P.clear = function (what) {
      const x = this.getExtension("EXT_disjoint_timer_query_webgl2") as { TIME_ELAPSED_EXT: number } | null;
      if (!m.card) {
        const info = this.getExtension("WEBGL_debug_renderer_info");
        m.card = info ? String(this.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "?";
      }
      if (x && !open) {
        const q = (open = this.createQuery());
        this.beginQuery(x.TIME_ELAPSED_EXT, q);
        queueMicrotask(() => {
          this.endQuery(x.TIME_ELAPSED_EXT);
          open = null;
          const look = () => {
            if (!this.getQueryParameter(q, this.QUERY_RESULT_AVAILABLE)) {
              setTimeout(look, 20);
              return;
            }
            m.gpu.push(this.getQueryParameter(q, this.QUERY_RESULT) / 1e6);
          };
          setTimeout(look, 20);
        });
      }
      clear.call(this, what);
    };
    P.drawArraysInstanced = draw;
  });
  const told: Record<string, Record<string, string | number>> = {};
  const take = async (name: string) => {
    await page.waitForTimeout(150);
    const m = await page.evaluate(() => {
      const m = (window as MeterWindow).measured,
        copy = { cpu: m.cpu, gpu: m.gpu, stall: m.stall, card: m.card };
      Object.assign(m, { cpu: [], gpu: [], stall: [] });
      return copy as { cpu: number[]; gpu: number[]; stall: number[]; card: string };
    });
    const of = (all: number[], part: number) =>
      all.length ? +all.toSorted((x, y) => x - y)[Math.floor((all.length - 1) * part)].toFixed(2) : "-";
    told[name] = {
      pictures: m.cpu.length,
      "cpu half": of(m.cpu, 0.5),
      "cpu 95%": of(m.cpu, 0.95),
      "gpu half": of(m.gpu, 0.5),
      "gpu 95%": of(m.gpu, 0.95),
      stalls: m.stall.length,
      "longest stall": of(m.stall, 1),
      "all stalls": +m.stall.reduce((n, s) => n + s, 0).toFixed(0),
    };
    return m.card;
  };
  await page.goto(link);
  await take("-");
  delete told["-"];
  const begun = Date.now();
  await page.goto(`${new URL("/", link)}?app#/long/a`);
  await page.locator("canvas").waitFor();
  await page.getByText("Reading the recording").waitFor({ state: "detached", timeout: 60_000 });
  const ready = Date.now() - begun;
  const card = await take("open it");
  const button = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await page.waitForTimeout(500);
  await take("nothing happens");
  await button("Play");
  await page.waitForTimeout(2000);
  await button("Pause");
  await take("play, all of it");
  const canvas = required(await page.locator("canvas").boundingBox());
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + 80);
  for (const zoom of [8, 64, 1024, 65536]) {
    await button("Show all");
    for (let z = zoom; z > 1; z /= 2) await button("Zoom in");
    await page.waitForTimeout(800);
    await take("-");
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + 80);
    for (let i = 0; i < 90; i++) {
      await page.mouse.wheel(i % 60 < 30 ? 40 : -40, 0);
      await page.waitForTimeout(8);
    }
    await take(`scroll, ${zoom} times closer`);
    delete told["-"];
  }
  console.log(`${a.minutes} minutes, 2 channels, on ${card}. Ready after ${ready} ms.`);
  console.table(told);
} finally {
  await browser.close();
  server.kill();
  rmSync(folder, { recursive: true });
}
