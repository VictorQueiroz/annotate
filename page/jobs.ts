import { required } from "../src/required.ts";
// The heavy work on a recording. It runs beside the page, in worker.ts, so that nothing of it ever holds up a picture.
import { hand, instance, type Engine } from "./instance";

export interface Found {
  from: number;
  to: number;
  /** As MIDI counts: 69 is A4. */
  pitch: number;
  strength: number;
}
/** What can be asked for, and what comes back. */
export interface Jobs {
  /** The SHA-256 of a file. The browser's own needs https, which there is none of on a local network. */
  sha256: [Blob, string];
  /** The sample rate that a sound file says it has, or 0. */
  rate: [Blob, number];
  /** Begins a recording. Its samples come after it, in order, and then `peaks` ends it. */
  record: [{ id: number; channels: number; samples: number; rate: number }, void];
  samples: [{ id: number; channel: number; data: Float32Array<ArrayBuffer> }, void];
  /** Its waveform, a buffer for each channel. */
  peaks: [{ id: number }, ArrayBuffer[]];
  forget: [{ id: number }, void];
  /** The notes in a part. Each channel begins `before` seconds ahead of it. */
  notes: [{ channels: Float32Array<ArrayBuffer>[]; rate: number; before: number; length: number }, Found[]];
}
export type Job = keyof Jobs;

export function worker(module: WebAssembly.Module) {
  const found: Found[] = [],
    recordings = new Map<number, { e: Engine; channels: number }>(),
    common = instance(module, {
      found: (from, to, pitch, strength) => found.push({ from: from, to: to, pitch: pitch, strength: strength }),
    });
  const does: { [J in Job]: (what: Jobs[J][0]) => Promise<Jobs[J][1]> } = {
    async sha256(file) {
      const e = await instance(module), // its own, because others can ask while it reads
        piece = 4 << 20;
      e.shaStart();
      for (let at = 0; at < file.size; at += piece)
        e.shaAdd(hand(e, new Uint8Array(await file.slice(at, at + piece).arrayBuffer())));
      const at = e.shaEnd();
      return [...new Uint8Array(e.memory.buffer, at, 32)].map((b) => b.toString(16).padStart(2, "0")).join("");
    },
    async rate(file) {
      const most = 4 << 20,
        [head, tail] = await Promise.all([file.slice(0, most).arrayBuffer(), file.slice(-most).arrayBuffer()]),
        e = await common;
      return e.rate(hand(e, new Uint8Array(head))) || e.rate(hand(e, new Uint8Array(tail)));
    },
    async record({ id, channels, samples, rate }) {
      const e = await instance(module);
      e.record(channels, samples, rate, 1);
      recordings.set(id, { e, channels });
    },
    async samples({ id, channel, data }) {
      const e = recordings.get(id)?.e;
      if (e) e.read(channel, hand(e, data) / 4);
    },
    async peaks({ id }) {
      const { e, channels } = required(recordings.get(id));
      recordings.delete(id);
      e.finish();
      return Array.from(
        { length: channels },
        (_, c) => e.memory.buffer.slice(e.peaks(c), e.peaks(c) + e.peaksSize(c)) as ArrayBuffer,
      );
    },
    async forget({ id }) {
      recordings.delete(id);
    },
    async notes({ channels, rate, before, length }) {
      const e = await common,
        [all, ...others] = channels;
      for (const o of others) for (let i = 0; i < o.length; i++) all[i] += o[i];
      if (others.length) for (let i = 0; i < all.length; i++) all[i] /= channels.length;
      found.length = 0;
      e.listen(hand(e, all) / 4, rate, before, length);
      return [...found];
    },
  };
  return does;
}
