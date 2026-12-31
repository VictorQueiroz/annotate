import { required } from "../src/required.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { openSurface } from "../page/device.ts";
import type { Strokes } from "../page/strokes.ts";

await test("queued waveform snapshots survive memory growth; only presented frames commit labels", async (t) => {
  const sent: number[] = [],
    labels: number[] = [],
    replies: Array<(result: string) => void> = [];
  const postMessage = (packet: string) => {
    sent.push(Buffer.from(packet, "base64")[32]);
    return new Promise<string>((resolve) => replies.push(resolve));
  };
  const saved = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries({
    window: { webkit: { messageHandlers: { vulkan: { postMessage } } } },
    ImageData: class {},
  })) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (saved[key]) Object.defineProperty(globalThis, key, saved[key]);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  if (!Uint8Array.prototype.toBase64) return t.skip("no native typed-array base64 bridge");
  const screen = {
    width: 1,
    height: 1,
    dataset: {},
    getContext: () => ({ putImageData() {}, drawImage() {}, globalCompositeOperation: "copy" as const }),
  };
  const device = await openSurface<Strokes>(screen, assert.fail, { gpu: () => assert.fail(), gl: () => assert.fail() });
  const memory = new WebAssembly.Memory({ initial: 1 });
  for (const i of [1, 2, 3]) {
    const strokes = new Uint8Array(memory.buffer, 0, 24);
    strokes[0] = i;
    device.draw({ strokes, presented: () => labels.push(i) });
  }
  memory.grow(1);
  assert.deepEqual(labels, []);
  for (const expected of [[1], [1, 3]]) {
    required(replies.shift())("AAAAAA==");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(labels, expected);
  }
  assert.deepEqual(sent, [1, 3]);
  device.close();
});
