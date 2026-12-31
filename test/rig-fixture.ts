import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Two joints, one skinned triangle. Elbow moves 0.5 m in one second.
// Assemble real GLB chunks rather than relying on an external exporter.
export function rigGLB() {
  const arrays = [
    new Float32Array([-0.6, -0.5, 0, 0.6, -0.5, 0, 0, 0.6, 0]),
    new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]),
    new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
    new Float32Array([0, 1]),
    new Float32Array([0, 0.5, 0, 0.5, 0.5, 0]),
    new Float32Array([
      1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -0.5, 0, 1,
    ]),
  ];
  let length = 0;
  const bufferViews = arrays.map((a) => {
    const byteOffset = length;
    length += a.byteLength;
    return { buffer: 0, byteOffset, byteLength: a.byteLength };
  });
  const json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [
      { mesh: 0, skin: 0, name: "Panel" },
      { name: "Shoulder", children: [2] },
      { name: "Elbow", translation: [0, 0.5, 0] },
    ],
    buffers: [{ byteLength: length }],
    bufferViews,
    accessors: ["VEC3", "VEC4", "VEC4", "SCALAR", "VEC3", "MAT4"].map((type, i) => ({
      type,
      bufferView: i,
      componentType: i === 1 ? 5121 : 5126,
      count: i < 3 ? 3 : 2,
      ...(i === 0 ? { min: [-0.6, -0.5, 0], max: [0.6, 0.6, 0] } : i === 3 ? { min: [0], max: [1] } : {}),
    })),
    skins: [{ joints: [1, 2], skeleton: 1, inverseBindMatrices: 5 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }],
    animations: [
      {
        name: "Reach",
        channels: [{ sampler: 0, target: { node: 2, path: "translation" } }],
        samplers: [{ input: 3, output: 4 }],
      },
    ],
  });
  const text = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const words = (...n: number[]) => Buffer.from(new Uint32Array(n).buffer);
  return Buffer.concat([
    words(0x46546c67, 2, 28 + text.length + length, text.length, 0x4e4f534a),
    text,
    words(length, 0x004e4942),
    ...arrays.map((a) => Buffer.from(a.buffer)),
  ]);
}
export async function fixture(lan = false) {
  const folder = mkdtempSync(join(tmpdir(), "annotate-ios-")),
    dir = join(folder, "rig");
  mkdirSync(dir);
  writeFileSync(join(dir, "arm.glb"), rigGLB());
  writeFileSync(
    join(dir, "job.json"),
    JSON.stringify({
      id: "rig",
      title: "Rig review",
      fields: [{ key: "marks", ask: "Mark a joint", type: "sections" }],
      tasks: [{ id: "reach", media: [{ type: "scene", file: "arm.glb" }] }],
    }),
  );
  const server = spawn(
    process.execPath,
    [
      join(import.meta.dirname, "../dist/cli.js"),
      "serve",
      "--folder",
      folder,
      "--port",
      "0",
      ...(lan ? [] : ["--local"]),
    ],
    { env: { ...process.env, ANNOTATE_HOME: join(folder, ".home") }, stdio: ["ignore", "pipe", "inherit"] },
  );
  const close = () => {
    server.kill();
    rmSync(folder, { recursive: true, force: true });
  };
  const link = await new Promise<string>((resolve, reject) => {
    server.on("exit", () => reject(Error("Fixture exited before it was ready")));
    server.stdout.on("data", (data) => {
      const url = String(data).match(/http:\S+/)?.[0];
      if (url) resolve(url);
    });
  }).catch((e) => {
    close();
    throw e;
  });
  return {
    link,
    close,
    marks() {
      const path = join(dir, "annotations"),
        name = readdirSync(path)[0];
      return (JSON.parse(readFileSync(join(path, name), "utf8")) as import("../src/jobs.ts").Saved).values
        .marks as import("../src/jobs.ts").Section[];
    },
  };
}
