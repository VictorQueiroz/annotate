import { required } from "../src/required.ts";
import type { Frame } from "./geometry";
import type { Strokes } from "./strokes";
export interface Surface<T = Frame> {
  name: string;
  lost?: Promise<GPUDeviceLostInfo>;
  draw(frame: T): void;
  close(): void;
}
export type Canvas = OffscreenCanvas | HTMLCanvasElement;

export type GLVersion = "webgl2" | "webgl";
type Pipeline<T> = {
  gpu: (canvas: Canvas) => Promise<Surface<T>>;
  gl: (canvas: Canvas, version: GLVersion) => Surface<T>;
};
type Native = { postMessage: (encoded: string) => Promise<string> };
let resident: symbol | undefined;

// The native bridge uses a length-prefixed, versioned packet. Waveform streams
// carry their own rectangular extent and don't displace a resident scene atlas.
function encode(frame: Frame | Strokes, w: number, h: number, id: symbol) {
  let parts: ArrayBufferView[];
  if ("strokes" in frame) {
    parts = [new Uint32Array([w, frame.strokes.length / 24, 0, 0, 0, h, 0, 2]), frame.strokes];
  } else {
    const { vertices, batches, uniforms, atlas, width, height } = frame,
      upload = resident !== id;
    parts = [
      new Uint32Array([w, vertices.length / 32, batches.length / 4, uniforms.length / 64, width, height, +upload, 1]),
      vertices,
      batches,
    ];
    if (upload) parts.push(uniforms, atlas);
    resident = id;
  }
  const length = parts.reduce((sum, p) => sum + p.byteLength, 0);
  if (length > 128000000 || Math.max(w, h) > 4096) throw Error("Frame too large for native bridge");
  const packet = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    packet.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), offset);
    offset += part.byteLength;
  }
  return packet.toBase64();
}
export async function openSurface<T extends Frame | Strokes>(
  screen: Pick<HTMLCanvasElement, "width" | "height" | "dataset"> & {
    getContext(
      type: "2d",
    ): Pick<CanvasRenderingContext2D, "putImageData" | "globalCompositeOperation" | "drawImage"> | null;
  },
  fail: (message: string) => void,
  pipeline: Pipeline<T>,
  redraw?: () => void,
): Promise<Surface<T>> {
  const out = required(screen.getContext("2d"));
  const native = (window as Window & { webkit?: { messageHandlers?: { vulkan?: Native } } }).webkit?.messageHandlers
    ?.vulkan;
  let closed = false,
    busy = false,
    pending: T | undefined,
    backend: Surface<T> | undefined,
    last: T | undefined;
  const id = Symbol();
  async function browser(skipGpu = false): Promise<Surface<T>> {
    for (const api of ["webgpu", "webgl2", "webgl"] as const) {
      if (api === "webgpu" && skipGpu) continue;
      for (const off of typeof OffscreenCanvas === "undefined" ? [false] : [true, false]) {
        try {
          const canvas = off ? new OffscreenCanvas(screen.width, screen.height) : document.createElement("canvas");
          canvas.width = screen.width;
          canvas.height = screen.height;
          let device = api === "webgpu" ? await pipeline.gpu(canvas) : pipeline.gl(canvas, api);
          let suspended = false;
          const lost = (e: Event) => {
            e.preventDefault();
            suspended = true;
          };
          const restore = () => {
            if (closed || api === "webgpu") return;
            try {
              device = pipeline.gl(canvas, api);
              suspended = false;
              if (redraw) redraw();
              else if (last) draw(last);
            } catch (e) {
              fail(String(e));
            }
          };
          canvas.addEventListener("webglcontextlost", lost);
          canvas.addEventListener("webglcontextrestored", restore);
          let replacement: Surface<T> | undefined,
            recovering = false;
          device.lost
            ?.then(async () => {
              if (closed) return;
              recovering = true;
              device.close();
              replacement = await browser(true);
              if (closed) {
                replacement.close();
                return;
              }
              screen.dataset.renderer = replacement.name;
              if (redraw) redraw();
              else if (last) replacement.draw(last);
            })
            .catch((e) => {
              if (!closed) fail(String(e));
            });
          function draw(frame: T) {
            if (replacement) return replacement.draw(frame);
            last = frame;
            if (recovering || suspended) return;
            if (canvas.width !== screen.width || canvas.height !== screen.height) {
              canvas.width = screen.width;
              canvas.height = screen.height;
            }
            device.draw(frame);
            out.globalCompositeOperation = "copy";
            out.drawImage(canvas, 0, 0);
            if ("strokes" in frame) frame.presented();
          }
          return {
            name: api,
            draw,
            close() {
              closed = true;
              canvas.removeEventListener("webglcontextlost", lost);
              canvas.removeEventListener("webglcontextrestored", restore);
              replacement?.close();
              if (!recovering) device.close();
            },
          };
        } catch {
          /* A failed context may claim the canvas; retry with a fresh one. */
        }
      }
    }
    throw Error("This device needs WebGPU or WebGL");
  }
  if (!native || !Uint8Array.prototype.toBase64) return browser();
  // One outstanding readback and one replaceable pending frame per surface.
  async function present() {
    busy = true;
    while (pending && !closed) {
      const current = pending,
        w = screen.width,
        h = screen.height;
      pending = undefined;
      try {
        const pixels = await required(native).postMessage(encode(current, w, h, id));
        if (!closed && w === screen.width && h === screen.height) {
          out.putImageData(new ImageData(new Uint8ClampedArray(Uint8Array.fromBase64(pixels).buffer), w, h), 0, 0);
          if ("strokes" in current) current.presented();
        }
      } catch {
        resident = undefined;
        backend = await browser();
        if (closed) backend.close();
        else {
          screen.dataset.renderer = backend.name;
          if (redraw) redraw();
          else backend.draw(pending ?? current);
          pending = undefined;
        }
        break;
      }
    }
    busy = false;
  }
  return {
    name: "vulkan",
    draw(v) {
      if (backend) return backend.draw(v);
      // A queued draw outlives the reactor call. WASM can reuse or detach
      // its stroke buffer before the current readback completes.
      pending = busy && "strokes" in v ? { ...v, strokes: v.strokes.slice() } : v;
      if (!busy)
        present().catch((e) => {
          if (!closed) fail(String(e));
        });
    },
    close() {
      closed = true;
      backend?.close();
    },
  };
}
