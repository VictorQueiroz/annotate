// The module in the page is a build of the sources in native/, and hashes as Node does.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sources } from "../native/sources.ts";

const module = new WebAssembly.Module(readFileSync(new URL("../page/engine.wasm", import.meta.url)));

await test("page/engine.wasm is built from the sources that are here", () => {
  const [mark] = WebAssembly.Module.customSections(module, "sources");
  assert.equal(new TextDecoder().decode(mark), sources(), "run `npm run native`");
});
await test("the engine asks for nothing but the page", () => {
  assert.deepEqual([...new Set(WebAssembly.Module.imports(module).map((i) => i.module))], ["env"]);
});
await test("the engine hashes", () => {
  const env = Object.fromEntries(WebAssembly.Module.imports(module).map((i) => [i.name, () => 0])),
    e = new WebAssembly.Instance(module, { env }).exports as WebAssembly.Exports & import("../page/instance.ts").Engine;
  e._initialize();
  const data = Buffer.from("abc".repeat(40_000));
  e.shaStart();
  for (let at = 0; at < data.length; at += 7777) {
    const part = data.subarray(at, at + 7777),
      room = e.room(part.length);
    new Uint8Array(e.memory.buffer).set(part, room);
    e.shaAdd(part.length);
  }
  const at = e.shaEnd();
  assert.equal(Buffer.from(e.memory.buffer, at, 32).toString("hex"), createHash("sha256").update(data).digest("hex"));
});

const model = new WebAssembly.Module(readFileSync(new URL("../page/model.wasm", import.meta.url)));
await test("the 3D engine matches its sources and has no host imports", () => {
  const [mark] = WebAssembly.Module.customSections(model, "sources");
  assert.equal(new TextDecoder().decode(mark), sources(), "run npm run native");
  assert.deepEqual(WebAssembly.Module.imports(model), []);
});

function scene(data: string, fbx: boolean) {
  const e = new WebAssembly.Instance(model).exports as WebAssembly.Exports & import("../page/geometry.ts").Reactor;
  e._initialize();
  const bytes = Buffer.from(data),
    at = e.input(bytes.length);
  new Uint8Array(e.memory.buffer, at, bytes.length).set(bytes);
  assert.equal(e.parse(fbx), fbx ? 0 : 1);
  return e;
}
await test("an ASCII FBX polygon can be picked", () => {
  const e = scene(
    `
; FBX 7.4.0 project file
FBXHeaderExtension:  {
 FBXHeaderVersion: 1003
 FBXVersion: 7400
}
Objects: {
 Geometry: 1, "Geometry::Panel", "Mesh" {
  Vertices: *9 {
   a: -1,-1,0,1,-1,0,0,1,0
  }
  PolygonVertexIndex: *3 {
   a: 0,1,-3
  }
 }
 Model: 2, "Model::Panel", "Mesh" {
  Version: 232
 }
}
Connections: {
 C: "OO",1,2
 C: "OO",2,0
}
`,
    true,
  );
  assert.equal(e.finish(), 1);
  assert.ok(e.frame(-1, 0, -1, 0, 0, 1));
  assert.equal(e.pick(0, 0), 0);
  assert.equal(e.pick(0.9, 0.9), -1);
});

await test("glTF instances are picked independently", () => {
  const bytes = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0, -2, 0, 0, 2, 0, 0]);
  const e = scene(
    JSON.stringify({
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      extensionsUsed: ["EXT_mesh_gpu_instancing"],
      nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1 } } } }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      buffers: [{ uri: "mesh.bin", byteLength: bytes.byteLength }],
      bufferViews: [
        { buffer: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 24 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, type: "VEC3", count: 3, min: [-1, -1, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5126, type: "VEC3", count: 2 },
      ],
    }),
    false,
  );
  assert.equal(e.buffer(0, 1), 0);
  const at = e.buffer(0, bytes.byteLength);
  new Float32Array(e.memory.buffer, at, bytes.length).set(bytes);
  assert.equal(e.finish(), 2);
  assert.ok(e.frame(-1, 0, -1, 0, 0, 1));
  assert.equal(e.pick(-0.63, 0), 0);
  assert.equal(e.pick(0.63, 0), 1);
  assert.equal(e.pick(0, 0), -1);
});

const position = { componentType: 5126, type: "VEC3", count: 3, min: [-1, -1, 0], max: [1, 1, 0] };
const primitive = { attributes: { POSITION: 0 } };
const triangle = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
function modelWith(bytes: Uint8Array, parts: object) {
  const e = scene(
    JSON.stringify({
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [primitive] }],
      buffers: [{ uri: "data.bin", byteLength: bytes.length }],
      bufferViews: [{ buffer: 0, byteLength: bytes.length }],
      accessors: [{ ...position, bufferView: 0 }],
      ...parts,
    }),
    false,
  );
  const at = e.buffer(0, bytes.length);
  new Uint8Array(e.memory.buffer, at, bytes.length).set(bytes);
  return e;
}
function checkTriangle(e: ReturnType<typeof scene>) {
  assert.equal(e.finish(), 1);
  assert.equal(e.count(), 3);
  assert.ok(e.frame(-1, 0, -1, 0, 0, 1));
  assert.equal(e.pick(0, 0), 0);
  assert.equal(e.pick(0.5, 0.5), -1);
}
await test("sparse positions materialize over zero and reject out-of-range or unordered patches", () => {
  const make = (ids: number[]) =>
    modelWith(Buffer.concat([Buffer.from([...ids, 0]), Buffer.from(triangle.buffer)]), {
      bufferViews: [
        { buffer: 0, byteLength: 3 },
        { buffer: 0, byteOffset: 4, byteLength: 36 },
      ],
      accessors: [
        {
          ...position,
          sparse: { count: 3, indices: { componentType: 5121, bufferView: 0 }, values: { bufferView: 1 } },
        },
      ],
    });
  checkTriangle(make([0, 1, 2]));
  assert.equal(make([0, 1, 3]).finish(), 0);
  assert.equal(make([0, 2, 1]).finish(), 0);
});
await test("Draco mesh and Meshopt vertex streams decode without fallback geometry", () => {
  // The same triangle above, encoded once with draco_encoder 1.5.9 (OBJ f 1 2 3)
  // and meshopt_encodeVertexBuffer 1.3 (count 3, stride 12).
  const draco = Buffer.from(
    "RFJBQ08CAgEBAAAAAwEAAQAAAQf/AREB/wAAAQAJAwAAAgEBAQAMA1UVI60qAwRwgel/AADwfwEAAAAAAAD/BwAAAACAvwAAgL8AAAAAAAAAQAs=",
    "base64",
  );
  const dracoScene = (bytes: Buffer) =>
    modelWith(bytes, {
      extensionsUsed: ["KHR_draco_mesh_compression"],
      extensionsRequired: ["KHR_draco_mesh_compression"],
      meshes: [
        {
          primitives: [
            {
              ...primitive,
              indices: 1,
              extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } } },
            },
          ],
        },
      ],
      accessors: [position, { componentType: 5123, type: "SCALAR", count: 3 }],
    });
  checkTriangle(dracoScene(draco));
  assert.equal(dracoScene(draco.subarray(0, 9)).finish(), 0);
  const stream = Buffer.from("ofrqqgAA/wD/fQAA/wAAAAAAAAAAAAAAgL8AAIC/AAAAAAAAAA==", "base64");
  for (const ext of ["EXT_meshopt_compression", "KHR_meshopt_compression"]) {
    const packed = (count: number) =>
      modelWith(stream, {
        extensionsUsed: [ext],
        extensionsRequired: [ext],
        bufferViews: [
          {
            buffer: 0,
            byteLength: 36,
            byteStride: 12,
            extensions: { [ext]: { buffer: 0, byteLength: stream.length, byteStride: 12, count, mode: "ATTRIBUTES" } },
          },
        ],
      });
    checkTriangle(packed(3));
    assert.equal(packed(4).finish(), 0);
  }
});
await test("alpha coverage controls GPU pass order and picking", () => {
  for (const mode of ["BLEND", "MASK", "OPAQUE"]) {
    const e = modelWith(new Uint8Array(triangle.buffer), {
      scenes: [{ nodes: [0, 1] }],
      nodes: [{ mesh: 0, translation: [0, 0, 0.2] }, { mesh: 1 }],
      meshes: [0, 1].map((material) => ({ primitives: [{ ...primitive, material }] })),
      images: [{ uri: "ink.png" }],
      textures: [{ source: 0 }],
      materials: [
        {
          extensions: { KHR_materials_unlit: {} },
          alphaMode: mode,
          alphaCutoff: 0.75,
          pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
        },
        { extensions: { KHR_materials_unlit: {} }, pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1] } },
      ],
    });
    assert.equal(e.finish(), 2);
    const at = e.texture(0, 1, 1);
    for (const alpha of [128, 0]) {
      new Uint8Array(e.memory.buffer, at, 4).set([255, 0, 0, alpha]);
      assert.ok(e.frame(-1, 0, -1, 0, 0, 1));
      const batches = new Uint32Array(e.memory.buffer, e.batches(), e.batchCount() * 4);
      assert.equal(batches[7], +(mode === "BLEND"));
      assert.equal(batches[2], +(mode === "BLEND"));
      const through = mode === "MASK" || (!alpha && mode === "BLEND");
      assert.equal(e.pick(0, 0), through ? 1 : 0);
    }
  }
});
await test("metallic and roughness factors reach GPU material blocks", () => {
  function sample(metallicFactor: number, roughnessFactor: number) {
    const e = modelWith(new Uint8Array(triangle.buffer), {
      meshes: [{ primitives: [{ ...primitive, material: 0 }] }],
      materials: [{ pbrMetallicRoughness: { metallicFactor, roughnessFactor, baseColorFactor: [0.7, 0.3, 0.1, 1] } }],
    });
    assert.equal(e.finish(), 1);
    const ptr = e.frame(-1, 0, -1, 0, 0, 1);
    assert.ok(ptr);
    return [...new Float32Array(e.memory.buffer, e.uniforms(), 2)];
  }
  assert.notDeepEqual(sample(1, 0.1), sample(0, 0.1));
  assert.notDeepEqual(sample(1, 0.1), sample(1, 0.8));
});

await test("dragging any film corner fixes the opposite point", () => {
  const env = Object.fromEntries(WebAssembly.Module.imports(module).map((i) => [i.name, () => 0]));
  const e = new WebAssembly.Instance(module, { env }).exports as WebAssembly.Exports &
    import("../page/instance.ts").Engine;
  e._initialize();
  for (const [mode, dx, dy] of [
    [3, -1, -1],
    [4, 1, -1],
    [5, -1, 1],
    [6, 1, 1],
  ]) {
    const ptr = e.region(mode, 0.25, 0.25, 0.5, 0.5, dx, dy);
    assert.deepEqual(
      [...new Float64Array(e.memory.buffer, ptr, 4)],
      [dx < 0 ? 0 : 0.25, dy < 0 ? 0 : 0.25, 0.75, 0.75],
    );
  }
});
