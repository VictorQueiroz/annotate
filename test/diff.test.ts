import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { sources } from "../native/sources.ts";
import { accept, type Task, type Field } from "../src/jobs.ts";

const task: Task = { id: "one", media: [{ type: "patch", file: "review.patch" }] };
const fields: Field[] = [
  { key: "notes", type: "sections", ask: "Review", fields: [{ key: "why", type: "text", ask: "Comment" }] },
];
const module = new WebAssembly.Module(readFileSync(new URL("../page/diff.wasm", import.meta.url)));
await test("patch boundaries are integers; FreeType reactor is current and needs no host", () => {
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.equal(new TextDecoder().decode(WebAssembly.Module.customSections(module, "sources")[0]), sources());
  assert.throws(() => accept({ fields }, task, { values: { notes: [{ from: 0.5, to: 1 }] } }), /integer/);
});

await test("20 MiB patch: viewport-sized paint, horizontal and vertical end jumps, saved range", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "annotate-diff-"));
  const dir = join(folder, "review");
  mkdirSync(dir);
  writeFileSync(join(dir, "job.json"), JSON.stringify({ id: "review", title: "Review patch", fields, tasks: [task] }));
  const count = 524288,
    body = "+012345678901234567890123456789\n".repeat(count - 1);
  writeFileSync(
    join(dir, "review.patch"),
    "-" + "x".repeat((20 << 20) - body.length - 5) + "tail" + body.replace(/^\+/, "\n"),
  );
  const server = spawn(
    process.execPath,
    [join(import.meta.dirname, "../dist/cli.js"), "serve", "--local", "--folder", folder, "--port", "0"],
    { env: { ...process.env, ANNOTATE_HOME: join(folder, ".home") }, stdio: ["ignore", "pipe", "inherit"] },
  );
  t.after(async () => {
    if (server.exitCode === null)
      await new Promise((done) => {
        server.once("exit", done);
        server.kill();
      });
    rmSync(folder, { recursive: true, force: true });
  });
  const link = await new Promise<string>((done, fail) => {
    server.once("exit", () => fail(Error("server failed")));
    server.stdout.on("data", (text) => {
      const url = String(text).match(/http:\S+/)?.[0];
      if (url) done(url);
    });
  });
  const browser = await chromium.launch({ channel: "chromium" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 960, height: 800 } });
  page.on("pageerror", (error) => t.diagnostic(String(error)));
  page.setDefaultTimeout(12000);
  await page.goto(link);
  await page.goto(new URL("/?app#/review/one", link).href);
  const canvas = page.locator("canvas[data-first]");
  await canvas.waitFor();
  const report = await canvas.evaluate(async (el) => {
    const canvas = el as HTMLCanvasElement,
      host =
        (
          canvas.parentElement ??
          (() => {
            throw Error("Missing browser fixture");
          })()
        ).parentElement ??
        (() => {
          throw Error("Missing browser fixture");
        })();
    const next = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const pixels = () =>
      new Set(
        new Uint32Array(
          (
            canvas.getContext("2d") ??
            (() => {
              throw Error("Missing browser fixture");
            })()
          ).getImageData(170, 0, 300, 48).data.buffer,
        ),
      ).size;
    host.scrollLeft = host.scrollWidth;
    await next();
    const colors = pixels();
    host.scrollLeft = 0;
    const frames = [];
    for (let i = 0; i <= 12; i++) {
      const start = performance.now();
      host.scrollTop = (host.scrollHeight * i) / 12;
      await next();
      frames.push(performance.now() - start);
    }
    return {
      colors,
      rows: Number(canvas.dataset.last) - Number(canvas.dataset.first) + 1,
      last: Number(canvas.dataset.last),
      height: canvas.height,
      width: canvas.width,
      viewport: host.clientWidth,
      frames,
    };
  });
  t.diagnostic(JSON.stringify(report));
  assert.ok(report.colors > 4);
  assert.equal(report.last, count);
  assert.ok(report.rows <= 18);
  assert.equal(report.height, 800);
  assert.equal(report.width, report.viewport * 2);
  await canvas.click({ position: { x: 100, y: 345 } });
  await canvas.click({ position: { x: 100, y: 395 } });
  await page.locator("textarea").fill("check the tail");
  await page.getByRole("button", { name: "Save and continue" }).click();
  const files = join(dir, "annotations");
  await t.test("round trip", async () => {
    for (let i = 0; i < 100 && !(existsSync(files) && readdirSync(files).length); i++)
      await new Promise((r) => setTimeout(r, 50));
    const saved = JSON.parse(readFileSync(join(files, readdirSync(files)[0]), "utf8")) as {
      values: { notes: import("../src/jobs.ts").Section[] };
    };
    const [note] = saved.values.notes;
    assert.deepEqual([note.from, note.to, note.values.why], [count - 3, count, "check the tail"]);
  });
});
