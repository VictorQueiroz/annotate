import { required } from "../src/required.ts";
import { compileAsset, compileMotion } from "@ludic-labs/assembly";
import { exportGLB } from "@ludic-labs/assembly/export";
import address from "./model.wasm?url";
import type { Loaded } from "./media";
import type { Section, RigTarget } from "../src/jobs";
export type View = Omit<NonNullable<Section["target"]>, "rig"> & { rig?: Omit<RigTarget, "samples"> };
export interface RigNode {
  node: number;
  parent: number;
  name: string;
  joint: boolean;
  index: number;
}
export interface Marker extends RigNode {
  x: number;
  y: number;
  depth: number;
  world: number[];
}

export type Resources = Map<string, Loaded>;

// The scene's C++ reactor owns geometry, poses, the camera and picking.
// JS only supplies verified files and hands the projected buffer to the device.
export interface Reactor {
  memory: WebAssembly.Memory;
  _initialize(): void;
  input(size: number): number;
  parse(fbx: boolean): number;
  uri(i: number): number;
  buffer(i: number, size: number): number;
  finish(): number;
  atlas(): number;
  width(): number;
  height(): number;
  blockCount(): number;
  uniforms(): number;
  batchCount(): number;
  batches(): number;
  passes(): number;
  passCount(): number;
  drawCount(): number;
  images(): number;
  used(i: number): number;
  imageURI(i: number): number;
  imageSize(i: number): number;
  imageBytes(i: number): number;
  texture(i: number, width: number, height: number): number;
  rigCount(): number;
  nodeId(i: number): number;
  nodeName(i: number): number;
  nodeParent(i: number): number;
  nodeJoint(i: number): number;
  markers(yaw: number, pitch: number, zoom: number): number;
  inspect(node: number): void;
  trail(path: number, yaw: number, pitch: number, zoom: number): number;
  track(i: number, clip: number, from: number, to: number): number;
  objectName(i: number): number;
  clipCount(): number;
  clipName(i: number): number;
  duration(i: number): number;
  count(): number;
  frame(clip: number, time: number, object: number, yaw: number, pitch: number, zoom: number): number;
  pick(x: number, y: number): number;
}
let compiled: Promise<WebAssembly.Module> | undefined;
async function reactor() {
  compiled ??= fetch(address)
    .then((r) => r.arrayBuffer())
    .then((bytes) => WebAssembly.compile(bytes))
    .catch((e) => {
      compiled = undefined;
      throw e;
    });
  const engine = (await WebAssembly.instantiate(await compiled)).exports as WebAssembly.Exports & Reactor;
  engine._initialize();
  return engine;
}

export async function geometry(name: string, file: Loaded, resources: Resources) {
  const ext = name.split(".").pop()?.toLowerCase();
  if (ext === "blend") {
    const preview = resources.get(name + "." + file.sum + ".glb");
    if (!preview) throw new Error("Run annotate blend and include its matching preview as a resource");
    file = preview;
  }
  const engine = await reactor(),
    decoder = new TextDecoder();
  function text(pointer: number) {
    if (!pointer) return "";
    const bytes = new Uint8Array(engine.memory.buffer);
    return decoder.decode(bytes.subarray(pointer, bytes.indexOf(0, pointer)));
  }
  let data: Uint8Array;
  if (ext === "json") {
    const asset = compileAsset(JSON.parse(await required(file.blob).text())),
      motion = resources.get(name.slice(0, -5) + ".motion.json");
    data = exportGLB({
      asset,
      ...(motion && { motion: { compiled: compileMotion(JSON.parse(await required(motion.blob).text()), asset) } }),
    });
  } else data = new Uint8Array(await required(file.blob).arrayBuffer());
  const start = engine.input(data.length);
  new Uint8Array(engine.memory.buffer, start, data.length).set(data);
  const buffers = engine.parse(ext === "fbx");
  if (buffers < 0) throw Error("Cannot read scene: " + name);
  async function resource(uri: string): Promise<Blob> {
    if (/^data:[^,]*;base64,/i.test(uri)) {
      const raw = atob(uri.slice(uri.indexOf(",") + 1));
      return new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))]);
    }
    // Do not fetch model-supplied URLs or paths. Only already verified task resources are visible.
    const path =
      name.slice(0, name.lastIndexOf("/") + 1) + decodeURIComponent(uri.replaceAll("\\", "/").replace(/^\.\//, ""));
    const blob = resources.get(path)?.blob;
    if (!blob) throw Error("Missing scene resource: " + path);
    return blob;
  }
  for (let i = 0; i < buffers; ++i) {
    const uri = text(engine.uri(i));
    if (!uri) continue;
    const bytes = new Uint8Array(await (await resource(uri)).arrayBuffer());
    const at = engine.buffer(i, bytes.length);
    if (!at) throw Error("Invalid scene resource");
    new Uint8Array(engine.memory.buffer, at, bytes.length).set(bytes);
  }
  const count = engine.finish();
  if (!count) throw Error("Invalid or unsupported scene. Expected 1 to 1,000,000 triangles");
  let budget = 64 * 1024 * 1024;
  for (let i = 0; i < engine.images(); i++) {
    if (!engine.used(i)) continue;
    const size = engine.imageSize(i),
      at = engine.imageBytes(i);
    const blob = size
      ? new Blob([new Uint8Array(engine.memory.buffer, at, size)])
      : await resource(text(engine.imageURI(i)));
    const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
    try {
      const { width, height } = bitmap;
      if (width > 8192 || height > 8192 || (budget -= width * height) < 0)
        throw Error("Scene textures exceed the pixel budget");
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = required(canvas.getContext("2d"));
      ctx.drawImage(bitmap, 0, 0);
      const bytes = ctx.getImageData(0, 0, width, height).data;
      const ptr = engine.texture(i, width, height);
      if (!ptr) throw Error("Cannot allocate texture");
      new Uint8Array(engine.memory.buffer, ptr, bytes.length).set(bytes);
    } finally {
      bitmap.close();
    }
  }
  const objects = Array.from(
    { length: count },
    (_, i) => i + 1 + ": " + (text(engine.objectName(i)) || "Mesh").slice(0, 480),
  );
  const nodes = Array.from({ length: engine.rigCount() }, (_, index) => {
    const node = engine.nodeId(index),
      joint = !!engine.nodeJoint(index);
    return {
      node,
      index,
      joint,
      parent: engine.nodeParent(index),
      name: text(engine.nodeName(index)).slice(0, 480) || (joint ? "Joint" : "Node") + " " + node,
    };
  });
  const rig = new Map(nodes.map((n) => [n.node, n]));
  let cached: { index: number; clip: number; from: number; to: number; path: number } | undefined;
  return {
    rig,
    nodes,
    trail(view: View, from: number, to: number) {
      const node = view.rig && rig.get(view.rig.node);
      if (!node || view.rig?.kind !== "trajectory" || to <= from) return "";
      if (cached?.index !== node.index || cached.clip !== view.clip || cached.from !== from || cached.to !== to) {
        const path = engine.track(node.index, view.clip, from, to);
        if (!path) throw Error("Cannot trace this motion");
        cached = { index: node.index, clip: view.clip, from, to, path };
      }
      const at = engine.trail(cached.path, view.yaw, view.pitch, view.zoom);
      const data = new Float32Array(engine.memory.buffer, at, 17 * 6);
      return Array.from({ length: 17 }, (_, i) =>
        [(data[i * 6] + 1) * 224, (1 - data[i * 6 + 1]) * 224].join(","),
      ).join(" ");
    },
    markers(view: View): Marker[] {
      const at = engine.markers(view.yaw, view.pitch, view.zoom);
      const data = new Float32Array(engine.memory.buffer, at, nodes.length * 6);
      return nodes.map((node, i) => ({
        ...node,
        x: (data[6 * i] + 1) / 2,
        y: (1 - data[6 * i + 1]) / 2,
        depth: data[6 * i + 2],
        world: [...data.subarray(6 * i + 3, 6 * i + 6)],
      }));
    },
    capture(view: View, from: number, to: number): NonNullable<Section["target"]> {
      const { rig: selection, ...camera } = view;
      if (!selection) return camera;
      const node = rig.get(selection.node);
      if (!node) throw Error("Missing rig node");
      cached = undefined;
      const at = engine.track(node.index, view.clip, from, to);
      if (!at) throw Error("Cannot sample this motion");
      const data = new Float32Array(engine.memory.buffer, at, 17 * 12);
      const samples = Array.from({ length: from.toFixed(6) === to.toFixed(6) ? 1 : 17 }, (_, i) => [
        ...data.subarray(i * 12, i * 12 + 12),
      ]);
      return { ...camera, rig: { ...selection, samples } };
    },
    objects,
    clips: Array.from({ length: engine.clipCount() }, (_, i) => ({
      name: text(engine.clipName(i)) || "Clip " + (i + 1),
      duration: engine.duration(i),
    })),
    frame(view: View, time: number) {
      engine.inspect(view.rig?.kind === "weights" ? view.rig.node : -1);
      const at = engine.frame(view.clip, time, objects.indexOf(view.object), view.yaw, view.pitch, view.zoom);
      if (!at) throw Error("Cannot evaluate this pose");
      const memory = engine.memory.buffer,
        width = engine.width(),
        height = engine.height();
      return {
        vertices: new Float32Array(memory, at, engine.drawCount() * 32),
        passes: new Uint32Array(memory, engine.passes(), engine.passCount() * 3),
        batches: new Uint32Array(memory, engine.batches(), engine.batchCount() * 4),
        uniforms: new Float32Array(memory, engine.uniforms(), engine.blockCount() * 64),
        atlas: new Uint8Array(memory, engine.atlas(), width * height * 4),
        width,
        height,
      };
    },
    pick(x: number, y: number) {
      return objects[engine.pick(x, y)] ?? "";
    },
  };
}

export type Frame = ReturnType<Awaited<ReturnType<typeof geometry>>["frame"]>;
