import { required } from "../src/required.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { accept, refit, type Job, type Task } from "../src/jobs.ts";

const task: Task = { id: "box", media: [{ type: "scene", file: "box.json" }] };
const job: Job = {
  id: "models",
  title: "Inspect geometry",
  fields: [
    { key: "marks", type: "sections", ask: "Mark the part", fields: [{ type: "text", key: "note", ask: "Why?" }] },
  ],
  tasks: [task],
};
const asset = {
  schema: "asset-assembly/0.3",
  units: "meters",
  materials: { paint: { color: "#4288cc" } },
  parts: {
    panel: {
      material: "paint",
      shape: { type: "box", size: { width: 1, height: 1, depth: 1 } },
      placement: { type: "absolute", selfAnchor: "center", position: { x: 0, y: 0, z: 0 } },
    },
  },
};

await test("scene poses and motion keep the target and camera", () => {
  const target = { object: "1: panel", clip: 0, yaw: 1, pitch: 0.5, zoom: 1.2 };
  const mark = { target, from: 1, to: 1, values: { note: "corner" }, written: {} };
  const values = { marks: [mark, { ...mark, to: 2 }] };
  const saved = accept(job, task, { values });
  assert.deepEqual(refit(job.fields, task, saved).values, values);
  for (const bad of [{ zoom: 0 }, { pitch: NaN }, { clip: 0.5 }, { object: 3 }])
    assert.throws(() => accept(job, task, { values: { marks: [{ ...mark, target: { ...target, ...bad } }] } }));
  assert.throws(() => accept(job, { id: "video", media: [{ type: "video", file: "v.mp4" }] }, { values }));
});

await test("pick a Ludic part and save its label", async (t) => {
  const jobs = mkdtempSync(join(tmpdir(), "annotate-models-")),
    dir = join(jobs, job.id);
  mkdirSync(dir);
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  writeFileSync(join(dir, "box.json"), JSON.stringify(asset));
  const page = await open(t, jobs);
  const canvas = page.locator("canvas[data-renderer]");
  try {
    await canvas.click();
    await page.getByRole("button", { name: "Mark object" }).click();
    await page.getByRole("textbox").fill("corner");
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByText("Saved", { exact: true }).first().waitFor();
    const path = join(dir, "annotations"),
      saved = JSON.parse(readFileSync(join(path, readdirSync(path)[0]), "utf8")) as {
        values: {
          marks: { from: number; to: number; target: { object: string; clip: number }; values: { note: string } }[];
        };
      };
    assert.match(saved.values.marks[0].target.object, /panel/);
    assert.equal(saved.values.marks[0].values.note, "corner");
  } catch (e) {
    console.error(await page.locator("body").innerText());
    throw e;
  }
});

await test("an external glTF buffer drives a selectable motion interval", async (t) => {
  const jobs = mkdtempSync(join(tmpdir(), "annotate-motion-")),
    dir = join(jobs, job.id);
  mkdirSync(dir);
  const media = [
    { type: "scene", file: "slide.gltf" },
    { type: "resource", file: "slide.bin" },
  ];
  writeFileSync(
    join(dir, "job.json"),
    JSON.stringify({ ...job, fields: [{ ...job.fields[0], fields: undefined }], tasks: [{ id: "move", media }] }),
  );
  const data = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 3, 0, 0]);
  writeFileSync(join(dir, "slide.bin"), data);
  writeFileSync(
    join(dir, "slide.gltf"),
    JSON.stringify({
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, name: "Panel" }],
      buffers: [{ uri: "slide.bin", byteLength: data.byteLength }],
      bufferViews: [
        { buffer: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 8 },
        { buffer: 0, byteOffset: 44, byteLength: 24 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, type: "VEC3", count: 3, min: [-1, -1, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5126, type: "SCALAR", count: 2, min: [0], max: [1] },
        { bufferView: 2, componentType: 5126, type: "VEC3", count: 2 },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      animations: [
        {
          name: "Slide",
          channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
          samplers: [{ input: 1, output: 2 }],
        },
      ],
    }),
  );
  const page = await open(t, jobs);
  const canvas = page.locator("canvas[data-renderer]");
  await canvas.click();
  await page.getByLabel("Motion", { exact: true }).selectOption("0");
  await page.getByText("Start motion").click();
  const red = () =>
    canvas.evaluate(
      (e) =>
        (
          (e as HTMLCanvasElement).getContext("2d") ??
          (() => {
            throw Error("Missing browser fixture");
          })()
        ).getImageData((e as HTMLCanvasElement).width / 2, (e as HTMLCanvasElement).height / 2, 1, 1).data[0],
    );
  assert.ok((await red()) > 100);
  await page.getByLabel("Position", { exact: true }).press("End");
  await page.getByText(/End motion/).click();
  await page.getByRole("button", { name: /Panel.*Slide/ }).waitFor();
  assert.ok((await red()) < 50);
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.getByText("Saved", { exact: true }).first().waitFor();
  const path = join(dir, "annotations"),
    saved = JSON.parse(readFileSync(join(path, readdirSync(path)[0]), "utf8")) as {
      values: {
        marks: { from: number; to: number; target: { object: string; clip: number }; values: { note: string } }[];
      };
    };
  const [mark] = saved.values.marks;
  assert.deepEqual([mark.target.clip, mark.from, mark.to], [0, 0, 1]);
});

async function open(t: import("node:test").TestContext, jobs: string, api: "auto" | "webgl2" | "webgl" = "auto") {
  const server = spawn(
    process.execPath,
    [join(import.meta.dirname, "../dist/cli.js"), "serve", "--folder", jobs, "--port", "5186"],
    { env: { ...process.env, ANNOTATE_HOME: join(jobs, ".home") } },
  );
  t.after(() => {
    server.kill();
    rmSync(jobs, { recursive: true, force: true });
  });
  server.stderr.pipe(process.stderr);
  let url = "";
  for await (const chunk of server.stdout) {
    url = String(chunk).match(/http:\S+/)?.[0] ?? "";
    if (url) break;
  }
  const browser = await chromium.launch({ channel: "chromium" });
  t.after(() => browser.close());
  const page = await browser.newPage({ deviceScaleFactor: api === "auto" ? 1 : 2 });
  if (api !== "auto")
    await page.addInitScript((api) => {
      Object.defineProperty(navigator, "gpu", { value: undefined });
      if (api === "webgl")
        for (const { prototype } of [HTMLCanvasElement, OffscreenCanvas]) {
          prototype.getContext = new Proxy(prototype.getContext, {
            apply(target, canvas, args) {
              return args[0] === "webgl2" ? null : (Reflect.apply(target, canvas, args) as RenderingContext | null);
            },
          });
        }
    }, api);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => console.error(e));
  await page.goto(url.replace(/\/\/[^:]+/, "//localhost"));
  await page.getByRole("button", { name: /Start/ }).click();
  return page;
}

await test("a declared PNG texture cuts a pickable hole in a glTF panel", async (t) => {
  const jobs = mkdtempSync(join(tmpdir(), "annotate-texture-")),
    dir = join(jobs, job.id);
  mkdirSync(dir);
  const media = [
    { type: "scene", file: "panel.gltf" },
    { type: "resource", file: "grid.png" },
  ];
  writeFileSync(join(dir, "job.json"), JSON.stringify({ ...job, tasks: [{ id: "grid", media }] }));
  // Transparent red, opaque green. A nearest sampler divides the panel down its center.
  writeFileSync(
    join(dir, "grid.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEElEQVR4nGP4zwAE/xn+AwAL/QL+6O7ISQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const data = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0, 0, 0, 1, 0, 0.5, 1]);
  writeFileSync(
    join(dir, "panel.gltf"),
    JSON.stringify({
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, name: "Screen" }],
      buffers: [
        {
          uri: "data:application/octet-stream;base64," + Buffer.from(data.buffer).toString("base64"),
          byteLength: data.byteLength,
        },
      ],
      bufferViews: [
        { buffer: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 24 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, type: "VEC3", count: 3, min: [-1, -1, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5126, type: "VEC2", count: 3 },
      ],
      images: [{ uri: "grid.png" }],
      textures: [{ source: 0, sampler: 0 }],
      samplers: [{ magFilter: 9728 }],
      materials: [
        {
          alphaMode: "MASK",
          extensions: { KHR_materials_unlit: {} },
          pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
        },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
    }),
  );
  const page = await open(t, jobs);
  const canvas = page.locator("canvas[data-renderer]");
  const colors = await canvas.evaluate((e) => {
    const ctx =
      (e as HTMLCanvasElement).getContext("2d") ??
      (() => {
        throw Error("Missing browser fixture");
      })();
    return [0.4, 0.6].map((x) => [...ctx.getImageData(x * ctx.canvas.width, ctx.canvas.height / 2, 1, 1).data]);
  });
  assert.ok(colors[0][1] < 40);
  assert.deepEqual(colors[1], [0, 255, 0, 255]);
  const box = required(await canvas.boundingBox());
  for (const [x, expected] of [
    [0.4, ""],
    [0.6, "1: Screen"],
  ] as const) {
    await canvas.click({ position: { x: x * box.width, y: box.height / 2 } });
    assert.equal(await page.getByLabel("Object", { exact: true }).inputValue(), expected);
  }
});

for (const api of ["auto", "webgl2", "webgl"] as const)
  await test(`GPU (${api}) blends a textured surface in linear light across resizes`, async (t) => {
    const jobs = mkdtempSync(join(tmpdir(), "annotate-blend-")),
      dir = join(jobs, job.id);
    mkdirSync(dir);
    const media = [{ type: "scene", file: "blend.gltf" }];
    writeFileSync(join(dir, "job.json"), JSON.stringify({ ...job, tasks: [{ id: "layers", media }] }));
    const positions = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
    const extensions = { KHR_materials_unlit: {} };
    writeFileSync(
      join(dir, "blend.gltf"),
      JSON.stringify({
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ nodes: [0, 1] }],
        nodes: [{ mesh: 0, translation: [0, 0, 0.1] }, { mesh: 1 }],
        buffers: [
          {
            uri: "data:application/octet-stream;base64," + Buffer.from(positions.buffer).toString("base64"),
            byteLength: 36,
          },
        ],
        bufferViews: [{ buffer: 0, byteLength: 36 }],
        accessors: [{ bufferView: 0, componentType: 5126, type: "VEC3", count: 3, min: [-1, -1, 0], max: [1, 1, 0] }],
        images: [
          {
            uri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPjfAAACgwGAQ7v4AwAAAABJRU5ErkJggg==",
          },
        ],
        textures: [{ source: 0 }],
        materials: [
          { extensions, alphaMode: "BLEND", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
          { extensions, pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } },
        ],
        meshes: [0, 1].map((material) => ({ primitives: [{ material, attributes: { POSITION: 0 } }] })),
      }),
    );
    const page = await open(t, jobs, api);
    const canvas = page.locator("canvas[data-renderer]");
    const device = await canvas.getAttribute("data-renderer");
    assert.ok(
      api === "auto" ? ["webgpu", "webgl2", "webgl"].includes(required(device)) : device === api,
      device ?? "missing device",
    );
    const initial = await canvas.evaluate((c) => (c as HTMLCanvasElement).width);
    await page.setViewportSize({ width: 364, height: 850 });
    await page.waitForFunction((initial) => {
      const canvas = document.querySelector("canvas[data-renderer]") as HTMLCanvasElement;
      return (
        canvas.width !== initial && canvas.width === Math.round(canvas.getBoundingClientRect().width * devicePixelRatio)
      );
    }, initial);
    const [r, g, b, a] = await canvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return [
        ...(
          c.getContext("2d") ??
          (() => {
            throw Error("Missing browser fixture");
          })()
        ).getImageData(c.width / 2, c.height / 2, 1, 1).data,
      ];
    });
    assert.ok(Math.abs(r - 187) <= 2 && g === 0 && Math.abs(b - 188) <= 2 && a === 255, [device, r, g, b, a].join(":"));
  });

for (const api of ["auto", "webgl2", "webgl"] as const)
  await test(`GPU (${api}) peels crossing panes independently of submission order`, async (t) => {
    const jobs = mkdtempSync(join(tmpdir(), "annotate-oit-")),
      dir = join(jobs, job.id);
    mkdirSync(dir);
    const media = [
      { type: "scene", file: "forward.gltf" },
      { type: "scene", file: "reverse.gltf" },
    ];
    writeFileSync(join(dir, "job.json"), JSON.stringify({ ...job, tasks: [{ id: "crossing", media }] }));
    const bytes = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0]);
    for (const [index, { file }] of media.entries()) {
      writeFileSync(
        join(dir, file),
        JSON.stringify({
          asset: { version: "2.0" },
          scene: 0,
          scenes: [{ nodes: [0, 1] }],
          nodes: (index ? [1, 0] : [0, 1]).map((mesh) => ({
            mesh,
            rotation: [0, (mesh ? 1 : -1) * Math.sin(0.2), 0, Math.cos(0.2)],
          })),
          buffers: [
            {
              uri: "data:application/octet-stream;base64," + Buffer.from(bytes.buffer).toString("base64"),
              byteLength: bytes.byteLength,
            },
          ],
          bufferViews: [{ buffer: 0, byteLength: bytes.byteLength }],
          accessors: [{ bufferView: 0, componentType: 5126, type: "VEC3", count: 6, min: [-1, -1, 0], max: [1, 1, 0] }],
          materials: [
            [1, 0, 0, 0.5],
            [0, 0, 1, 0.5],
          ].map((baseColorFactor) => ({
            extensions: { KHR_materials_unlit: {} },
            alphaMode: "BLEND",
            pbrMetallicRoughness: { baseColorFactor },
          })),
          meshes: [0, 1].map((material) => ({ primitives: [{ material, attributes: { POSITION: 0 } }] })),
        }),
      );
    }
    const page = await open(t, jobs, api);
    const canvas = page.locator("canvas[data-renderer]");
    await canvas.nth(1).waitFor({ state: "attached" });
    const result = await canvas.evaluateAll((elements) =>
      elements.map((el) => {
        const c = el as HTMLCanvasElement;
        return [0.4, 0.6].map((x) => [
          ...(
            c.getContext("2d") ??
            (() => {
              throw Error("Missing browser fixture");
            })()
          ).getImageData(x * c.width, c.height / 2, 1, 1).data,
        ]);
      }),
    );
    assert.deepEqual(result[0], result[1]);
    const [left, right] = result[0];
    assert.ok(
      Math.abs(left[2] - 188) < 4 &&
        Math.abs(left[0] - 138) < 4 &&
        Math.abs(right[0] - 188) < 4 &&
        Math.abs(right[2] - 138) < 4,
      JSON.stringify(result),
    );
  });
