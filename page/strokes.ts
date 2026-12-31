import { required } from "../src/required.ts";
import vert from "../native/vulkan/stroke.vert?raw";
import frag from "../native/vulkan/stroke.frag?raw";
import wgsl from "../native/vulkan/stroke.wgsl?raw";
import { openSurface, type Canvas, type Surface, type GLVersion } from "./device";
export type Strokes = { presented: () => void; strokes: Uint8Array<ArrayBuffer> };
export function glStrokes(canvas: Canvas, version: GLVersion): Surface<Strokes> {
  const gl = canvas.getContext(version, {
    antialias: true,
    depth: false,
    premultipliedAlpha: true,
  }) as WebGLRenderingContext;
  if (!gl) throw Error(version);
  const program = gl.createProgram();
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vert],
    [gl.FRAGMENT_SHADER, frag],
  ] as const) {
    const s = required(gl.createShader(kind));
    gl.shaderSource(s, source.replace("#version 450", "#define WEB 1"));
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw Error(gl.getShaderInfoLog(s) ?? "Stroke compilation failed");
    gl.attachShader(program, s);
    gl.deleteShader(s);
  }
  ["corner", "line", "width", "color"].forEach((name, i) => gl.bindAttribLocation(program, i, name));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error("Stroke link failed");
  gl.useProgram(program);
  const size = gl.getUniformLocation(program, "size");
  const core = version === "webgl2" ? (gl as WebGL2RenderingContext) : null;
  const angle = core ? null : gl.getExtension("ANGLE_instanced_arrays");
  const instanced = !!(core || angle);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 1, 2, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 4, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  if (instanced) {
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 0);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 24, 16);
    gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 24, 20);
    for (let i = 1; i <= 3; i++) {
      gl.enableVertexAttribArray(i);
      if (core) core.vertexAttribDivisor(i, 1);
      else required(angle).vertexAttribDivisorANGLE(i, 1);
    }
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  return {
    name: version,
    draw({ strokes }) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(size, canvas.width, canvas.height);
      if (!strokes.length) return;
      if (instanced) {
        gl.bufferData(gl.ARRAY_BUFFER, strokes, gl.STREAM_DRAW);
        if (core) core.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, strokes.length / 24);
        else required(angle).drawArraysInstancedANGLE(gl.TRIANGLE_STRIP, 0, 4, strokes.length / 24);
      } else {
        const data = new Float32Array(strokes.buffer, strokes.byteOffset, strokes.byteLength / 4);
        for (let i = 0; i < data.length; i += 6) {
          gl.vertexAttrib4fv(1, data.subarray(i, i + 4));
          gl.vertexAttrib1f(2, data[i + 4]);
          const j = i * 4 + 20;
          gl.vertexAttrib4f(3, strokes[j] / 255, strokes[j + 1] / 255, strokes[j + 2] / 255, strokes[j + 3] / 255);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      }
    },
    close() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
export async function gpuStrokes(canvas: Canvas): Promise<Surface<Strokes>> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw Error("No adapter");
  const context = canvas.getContext("webgpu") as GPUCanvasContext | null;
  if (!context) throw Error("No context");
  const device = await adapter.requestDevice(),
    format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: "premultiplied" });
  const module = device.createShaderModule({ code: wgsl });
  const over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" };
  const pipeline = await device
    .createRenderPipelineAsync({
      layout: "auto",
      vertex: {
        module,
        entryPoint: "vertex",
        buffers: [
          {
            arrayStride: 24,
            stepMode: "instance",
            attributes: [
              { shaderLocation: 0, format: "float32x4", offset: 0 },
              { shaderLocation: 1, format: "float32", offset: 16 },
              { shaderLocation: 2, format: "unorm8x4", offset: 20 },
            ],
          },
        ],
      },
      primitive: { topology: "triangle-strip" },
      fragment: { module, entryPoint: "fragment", targets: [{ format, blend: { color: over, alpha: over } }] },
    })
    .catch((e) => {
      device.destroy();
      throw e;
    });
  const size = device.createBuffer({ size: 8, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: size } }],
  });
  let buffer: GPUBuffer | undefined;
  return {
    name: "webgpu",
    lost: device.lost,
    draw({ strokes }) {
      if (!buffer || buffer.size < strokes.length) {
        buffer?.destroy();
        buffer = device.createBuffer({
          size: Math.max(4096, strokes.length * 2),
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
      }
      device.queue.writeBuffer(size, 0, new Float32Array([canvas.width, canvas.height]));
      device.queue.writeBuffer(buffer, 0, strokes);
      const encoder = device.createCommandEncoder(),
        pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: context.getCurrentTexture().createView(),
              clearValue: [0, 0, 0, 0],
              loadOp: "clear",
              storeOp: "store",
            },
          ],
        });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.setVertexBuffer(0, buffer);
      pass.draw(4, strokes.length / 24);
      pass.end();
      device.queue.submit([encoder.finish()]);
    },
    close() {
      context.unconfigure();
      device.destroy();
    },
  };
}

export const waveSurface = (screen: HTMLCanvasElement, fail: () => void, redraw: () => void) =>
  openSurface<Strokes>(screen, fail, { gpu: gpuStrokes, gl: glStrokes }, redraw);
