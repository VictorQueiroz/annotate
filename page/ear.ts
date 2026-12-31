// Finds the notes in what is on the screen. It asks for one short part after the other, and decides only then which one
// is next. So when the person goes elsewhere, the rest of the old place is simply never asked for.
import { ask } from "./beside";
import type { Found } from "./jobs";

/** Seconds in one part. */
const PART = 4;
/** With more on the screen than this, notes would be too narrow to be seen, and nothing is looked for. */
const MOST = 120;

export interface Looking {
  from: number;
  to: number;
  marker: number;
  playing: boolean;
}
export class Ear {
  #sound: AudioBuffer;
  #around: number;
  #found: (notes: Found[]) => void;
  #known = new Set<number>();
  #busy = false;
  #now: number | undefined;
  #over = false;
  #at: Looking | undefined;
  constructor(sound: AudioBuffer, around: number, found: (notes: Found[]) => void) {
    this.#sound = sound;
    this.#around = around;
    this.#found = found;
  }
  /** Whether everything on the screen has been looked at. */
  get done() {
    const v = this.#at,
      n = this.#now;
    // The one that is being looked at counts too, when it is on the screen.
    if (v && n !== undefined && n * PART < v.to && (n + 1) * PART > v.from) return false;
    return this.#next(false) === undefined;
  }
  /** Says what is on the screen now. */
  look(at: Looking) {
    this.#at = at;
    this.#work().catch(console.error);
  }
  close() {
    this.#over = true;
  }
  /** What can be seen comes first, from the marker or the middle outwards, and then what will be seen soon. */
  #next(ahead = true): number | undefined {
    const v = this.#at;
    if (!v || v.to - v.from > MOST) return;
    const last = Math.ceil(this.#sound.duration / PART) - 1,
      a = Math.floor(v.from / PART),
      b = Math.min(last, Math.ceil(v.to / PART) - 1),
      seen = v.playing && v.marker >= v.from && v.marker <= v.to ? v.marker : (v.from + v.to) / 2,
      parts = Array.from({ length: Math.max(0, b - a + 1) }, (_, n) => a + n).filter((n) => !this.#known.has(n));
    if (parts.length)
      return parts.reduce((x, y) => (Math.abs((y + 0.5) * PART - seen) < Math.abs((x + 0.5) * PART - seen) ? y : x));
    return ahead ? [b + 1, a - 1].find((n) => n >= 0 && n <= last && !this.#known.has(n)) : undefined;
  }
  async #work() {
    if (this.#busy) return;
    this.#busy = true;
    for (let part; !this.#over && (part = this.#next()) !== undefined;) {
      this.#known.add((this.#now = part));
      const { sampleRate: rate, length: end, duration, numberOfChannels } = this.#sound,
        from = part * PART,
        length = Math.min(PART, duration - from),
        first = Math.max(0, Math.floor((from - this.#around) * rate)),
        last = Math.min(end, Math.ceil((from + length + this.#around) * rate));
      const channels = Array.from({ length: Math.min(2, numberOfChannels) }, (_, c) => {
        const data = new Float32Array(last - first);
        this.#sound.copyFromChannel(data, c, first);
        return data;
      });
      const notes = await ask(
        "notes",
        { channels, rate, before: from - first / rate, length },
        channels.map((c) => c.buffer),
      ).catch(() => []); // without notes, the waveform is the same as before
      this.#now = undefined;
      if (this.#over) return;
      this.#found(notes.map((n) => ({ ...n, from: n.from + from, to: n.to + from })));
    }
    this.#busy = false;
  }
}
