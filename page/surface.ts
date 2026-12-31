import { required } from "../src/required.ts";

import type { Frame } from "./geometry";
import vert from "../native/vulkan/mesh.vert?raw";
import frag from "../native/vulkan/mesh.frag?raw";
import wgsl from "../native/vulkan/mesh.wgsl?raw";

import { openSurface, type Canvas, type Surface } from "./device";
export type { Surface } from "./device";
// Phase values and attachment indices come from paint::plan in draw.hpp.
const SOLID = 0,
  PREPASS = 1,
  FIRST_DEPTH = 2,
  NEXT_DEPTH = 3,
  COMPOSITE = 4,
  FINISH = 5;
const selecting = (phase: number) => phase === FIRST_DEPTH || phase === NEXT_DEPTH;
const clear = [0.00719441, 0.01002283, 0.0173891, 1] as const;
function glSurface(canvas: Canvas, version: "webgl2" | "webgl"): Surface {
  const gl = canvas.getContext(version, { antialias: false }) as WebGLRenderingContext;
  if (!gl) throw Error(version);
  function program(v: string, f: string) {
    const p = gl.createProgram();
    for (const [kind, source] of [
      [gl.VERTEX_SHADER, v],
      [gl.FRAGMENT_SHADER, f],
    ] as const) {
      const shader = required(gl.createShader(kind));
      gl.shaderSource(shader, source.replace("#version 450", "#define WEB 1"));
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw Error(gl.getShaderInfoLog(shader) ?? "Shader failed");
      gl.attachShader(p, shader);
      gl.deleteShader(shader);
    }
    ["position", "tint", "normal", "tangent", "a", "b", "c", "d"].forEach((name, i) =>
      gl.bindAttribLocation(p, i, name),
    );
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p) ?? "Link failed");
    return p;
  }
  const mesh = program(vert, frag),
    uniform = gl.getUniformLocation(mesh, "m[0]");
  // WebGL 1 has no mandatory sRGB color attachment. Composite in linear
  // light in an FBO, then encode exactly once in a full-screen pass.
  const display = program(
    "attribute vec2 position; varying vec2 uv; void main(){uv=position*.5+.5;gl_Position=vec4(position,0.,1.);}",
    `precision highp float; varying vec2 uv; uniform sampler2D tex;
 void main(){
 vec3 c=texture2D(tex,uv).rgb;
 gl_FragColor=vec4(mix(12.92*c,1.055*pow(c,vec3(1./2.4))-.055,step(vec3(.0031308),c)),1.);
 }`,
  );
  const buffer = gl.createBuffer(),
    quad = gl.createBuffer(),
    atlas = gl.createTexture(),
    color = gl.createTexture(),
    depth = gl.createRenderbuffer(),
    keys = [gl.createTexture(), gl.createTexture()],
    scratch = gl.createRenderbuffer(),
    phaseLocation = gl.getUniformLocation(mesh, "phase"),
    fbo = gl.createFramebuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  function image(texture: WebGLTexture | null, w: number, h: number, data: Uint8Array<ArrayBuffer> | null) {
    if (Math.max(w, h) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw Error("Scene exceeds device texture size");
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }
  // Avoid a 16-bit scratch depth test choosing different fragments on
  // opposite submissions near a crossing. WebGL 1 provides packed depth/stencil.
  const packed = version === "webgl",
    depthFormat = packed ? gl.DEPTH_STENCIL : (gl as WebGL2RenderingContext).DEPTH_COMPONENT24,
    depthPoint = packed ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT;
  let side = 0,
    peelSide = 0,
    uploaded = false;
  gl.useProgram(mesh);
  gl.uniform1i(gl.getUniformLocation(mesh, "previous"), 1);
  gl.disable(gl.DITHER);
  gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);
  gl.clearColor(...clear);
  return {
    name: version,
    draw({ vertices, passes, batches, uniforms, width, height, atlas: bytes }) {
      if (!uploaded) {
        image(atlas, width, height, bytes);
        uploaded = true;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      if (side !== canvas.width || (passes.length > 3 && peelSide !== canvas.width)) {
        side = canvas.width;
        image(color, side, side, null);
        if (passes.length > 3) {
          peelSide = side;
          for (const key of keys) image(key, side, side, null);
          gl.bindRenderbuffer(gl.RENDERBUFFER, scratch);
          gl.renderbufferStorage(gl.RENDERBUFFER, depthFormat, side, side);
        }
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
        gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, depthFormat, side, side);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, depthPoint, gl.RENDERBUFFER, depth);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
          throw Error("Incomplete scene framebuffer");
      }
      gl.viewport(0, 0, side, side);
      gl.useProgram(mesh);
      gl.bindTexture(gl.TEXTURE_2D, atlas);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STREAM_DRAW);
      for (let i = 0; i < 8; i++) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 128, i * 16);
      }
      gl.enable(gl.DEPTH_TEST);
      gl.uniform1f(gl.getUniformLocation(mesh, "side"), side);
      for (let k = 0; k < passes.length; k += 3) {
        const phase = passes[k],
          peel = selecting(phase),
          blend = phase >= COMPOSITE;
        gl.uniform1i(phaseLocation, phase);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, phase === SOLID ? atlas : keys[passes[k + 1]]);
        gl.activeTexture(gl.TEXTURE0);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_2D,
          peel ? keys[passes[k + 2]] : color,
          0,
        );
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, depthPoint, gl.RENDERBUFFER, peel ? scratch : depth);
        gl.depthMask(!blend);
        gl.depthFunc(phase === FINISH ? gl.EQUAL : gl.LESS);
        if (blend) gl.enable(gl.BLEND);
        else {
          gl.disable(gl.BLEND);
          if (peel) gl.clearColor(1, 1, 1, 1);
          else if (phase === PREPASS) gl.clearColor(0, 0, 0, 0);
          else gl.clearColor(...clear);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        }
        for (let i = 0; i < batches.length; i += 4) {
          if (!!batches[i + 3] !== (peel || phase === COMPOSITE)) continue;
          const offset = batches[i + 2] * 64;
          gl.uniform4fv(uniform, uniforms.subarray(offset, offset + 44));
          gl.drawArrays(gl.TRIANGLES, batches[i], batches[i + 1]);
        }
      }
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(display);
      gl.bindTexture(gl.TEXTURE_2D, color);
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      for (let i = 1; i < 8; i++) gl.disableVertexAttribArray(i);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    close() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
async function gpuSurface(canvas: Canvas): Promise<Surface> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw Error("No adapter");
  const context = canvas.getContext("webgpu") as GPUCanvasContext | null;
  if (!context) throw Error("No GPU context");
  const device = await adapter.requestDevice({
      requiredLimits: { maxBufferSize: Math.min(adapter.limits.maxBufferSize, 384000000) },
    }),
    format = navigator.gpu.getPreferredCanvasFormat(),
    srgb = (format + "-srgb") as GPUTextureFormat;
  context.configure({ device, format, viewFormats: [srgb] });
  const module = device.createShaderModule({ code: wgsl });
  const binding = device.createBindGroupLayout({
    entries: [
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true, minBindingSize: 176 } },
    ],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [binding] });
  const pipelines = await Promise.all(
    [SOLID, PREPASS, FIRST_DEPTH, NEXT_DEPTH, COMPOSITE, FINISH].map((phase) =>
      device.createRenderPipelineAsync({
        layout,
        vertex: {
          module,
          entryPoint: "vertex",
          buffers: [
            {
              arrayStride: 128,
              attributes: Array.from({ length: 8 }, (_, i) => ({
                shaderLocation: i,
                format: "float32x4" as const,
                offset: 16 * i,
              })),
            },
          ],
        },
        fragment: {
          module,
          entryPoint: "fragment",
          constants: { phase },
          targets: [
            {
              format: selecting(phase) ? "rgba8unorm" : srgb,
              blend:
                phase >= COMPOSITE
                  ? {
                      color: { srcFactor: "one-minus-dst-alpha", dstFactor: "one" },
                      alpha: { srcFactor: "one-minus-dst-alpha", dstFactor: "one" },
                    }
                  : undefined,
            },
          ],
        },
        depthStencil: {
          format: "depth24plus",
          depthCompare: phase === FINISH ? "equal" : "less",
          depthWriteEnabled: phase < COMPOSITE,
        },
      }),
    ),
  ).catch((e) => {
    device.destroy();
    throw e;
  });
  let groups: GPUBindGroup[] = [],
    keys: GPUTexture[] = [],
    scratch: GPUTexture | undefined,
    image: GPUTexture | undefined,
    blocks: GPUBuffer | undefined,
    buffer: GPUBuffer | undefined,
    depth: GPUTexture | undefined;
  return {
    name: "webgpu",
    lost: device.lost,
    draw({ vertices, passes, batches, width, height, atlas, uniforms }) {
      if (Math.max(vertices.byteLength, uniforms.byteLength) > device.limits.maxBufferSize)
        throw Error("Scene exceeds WebGPU buffer size");
      if (!image) {
        image = device.createTexture({
          size: [width, height],
          format: "rgba8unorm",
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        device.queue.writeTexture({ texture: image }, atlas, { bytesPerRow: width * 4 }, [width, height]);
        blocks = device.createBuffer({
          size: uniforms.byteLength,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(blocks, 0, uniforms);
      }
      if (!depth || depth.width !== canvas.width || (passes.length > 3 && !keys.length)) {
        depth?.destroy();
        scratch?.destroy();
        keys.forEach((key) => key.destroy());
        keys = [];
        const size = [canvas.width, canvas.height];
        const z = () => device.createTexture({ size, format: "depth24plus", usage: GPUTextureUsage.RENDER_ATTACHMENT });
        depth = z();
        if (passes.length > 3) {
          scratch = z();
          keys = [0, 1].map(() =>
            device.createTexture({
              size,
              format: "rgba8unorm",
              usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
            }),
          );
        }
        groups = (keys.length ? keys : [image]).map((key) =>
          device.createBindGroup({
            layout: binding,
            entries: [
              { binding: 0, resource: required(image).createView() },
              { binding: 1, resource: { buffer: required(blocks), size: 176 } },
              { binding: 2, resource: key.createView() },
            ],
          }),
        );
      }
      if (!buffer || buffer.size < vertices.byteLength) {
        buffer?.destroy();
        buffer = device.createBuffer({
          size: Math.max(128, vertices.byteLength),
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
      }
      device.queue.writeBuffer(buffer, 0, vertices);
      const encoder = device.createCommandEncoder(),
        target = context.getCurrentTexture().createView({ format: srgb });
      for (let k = 0; k < passes.length; k += 3) {
        const phase = passes[k],
          peel = selecting(phase),
          loadOp = phase >= COMPOSITE ? "load" : "clear";
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: peel ? keys[passes[k + 2]].createView() : target,
              clearValue: peel ? [1, 1, 1, 1] : phase === PREPASS ? [0, 0, 0, 0] : [...clear],
              loadOp,
              storeOp: "store",
            },
          ],
          depthStencilAttachment: {
            view: (peel ? required(scratch) : depth).createView(),
            depthClearValue: 1,
            depthLoadOp: loadOp,
            depthStoreOp: peel ? "discard" : "store",
          },
        });
        pass.setVertexBuffer(0, buffer);
        pass.setPipeline(pipelines[phase]);
        for (let i = 0; i < batches.length; i += 4) {
          if (!!batches[i + 3] !== (peel || phase === COMPOSITE)) continue;
          pass.setBindGroup(0, groups[passes[k + 1]], [batches[i + 2] * 256]);
          pass.draw(batches[i + 1], 1, batches[i]);
        }
        pass.end();
      }
      device.queue.submit([encoder.finish()]);
    },
    close() {
      context.unconfigure();
      device.destroy();
    },
  };
}

export const surface = (screen: HTMLCanvasElement, fail: (message: string) => void) =>
  openSurface<Frame>(screen, fail, { gl: glSurface, gpu: gpuSurface });
