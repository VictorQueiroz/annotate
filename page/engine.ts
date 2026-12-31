import { required } from "../src/required.ts";
import type { Surface } from "./device";
import type { Strokes } from "./strokes";
// The other side of native/src/web.cpp: what the engine asks of a browser, and what it offers. The engine is C++.
import { ask, prepare } from "./beside";
import { Ear } from "./ear";
import { hand, instance, type Engine, type Env } from "./instance";
import { LOOKS, type Taste } from "./places";

/** The SHA-256 of a file. */
export const sha256 = (file: Blob) => ask("sha256", file);
/** The sample rate that a sound file says it has, or 0. */
export const rateOf = (file: Blob) => ask("rate", file);

const NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"] as const;
export type Color = "wave" | "loud" | "section" | "chosen" | "edge" | "playhead" | "grid" | "shade" | `note ${number}`;
/** The notes that can be found, as MIDI counts them: E1 to C7. */
const LOWEST = 28,
  HIGHEST = 96;
export const NOTES = Array.from({ length: HIGHEST - LOWEST + 1 }, (_, n) => LOWEST + n);
const COLORS: Color[] = [
  ...(["wave", "loud", "section", "chosen", "edge", "playhead", "grid", "shade"] as const),
  ...NOTES.map((pitch) => `note ${pitch}` as const),
];
export interface Listener {
  seek(seconds: number): void;
  select(index: number): void;
  /** A section while it is moved, or null when that is over. */
  live(section: { from: number; to: number } | null): void;
  /** An index after the last one means a new section. */
  done(index: number, from: number, to: number): void;
  /** Where the view is, or is going to, and on which side of it the marker is: -1, 1, or 0 when it can be seen. */
  viewed(from: number, to: number, lost: number): void;
  /** The first notes were found. */
  musical(): void;
  /** The engine or the graphics card gave up. */
  failed(): void;
}

/** One recording on one canvas. All lengths that come in are in CSS pixels. */
export class Wave {
  #e!: Engine;
  #device?: Surface<Strokes>;
  #canvas: HTMLCanvasElement;
  #ruler: HTMLElement;
  #listener: Listener;
  #scale = 1;
  #frame = 0;
  /** When the last picture was drawn, while the view moves by itself. */
  #then = 0;
  #over = false;

  #labels: { x: number; y: number; text: string; color: string }[] = [];
  #ear: Ear | undefined;
  #sound: AudioBuffer | null = null;
  #seconds = 0;
  #css = new Map<Color, string>();
  #marker = 0;
  #playing = false;
  #notes = true;
  #look: Taste["look"] = "exact";
  #viewed = "";

  private constructor(canvas: HTMLCanvasElement, ruler: HTMLElement, listener: Listener) {
    this.#canvas = canvas;
    this.#ruler = ruler;
    this.#listener = listener;
  }
  static async open(
    canvas: HTMLCanvasElement,
    ruler: HTMLElement,
    sound: AudioBuffer | null,
    seconds: number,
    listener: Listener,
    gone: AbortSignal,
  ): Promise<Wave> {
    const w = new Wave(canvas, ruler, listener);
    try {
      w.#e = await instance(await prepare(), w.#browser());
      w.#device = await (
        await import("./strokes")
      ).waveSurface(
        canvas,
        () => {
          if (!w.#over) {
            w.close();
            listener.failed();
          }
        },
        () => {
          if (!w.#over) w.#frame ||= requestAnimationFrame(w.#draw);
        },
      );
      canvas.dataset.renderer = w.#device.name;
      w.#seconds = seconds;
      if (sound) w.#take(sound, await peaksOf(sound, gone));
      else {
        w.#e.record(0, 0, 48000, seconds);
        w.#e.finish();
      }
      gone.throwIfAborted();
      return w;
    } catch (e) {
      w.close();
      throw e;
    }
  }
  #take(sound: AudioBuffer, peaks: ArrayBuffer[]) {
    this.#sound = sound;
    this.#e.record(sound.numberOfChannels, sound.length, sound.sampleRate, this.#seconds);
    for (const [c, p] of peaks.entries())
      if (!this.#e.take(c, hand(this.#e, new Uint8Array(p)))) throw new Error("the waveform does not fit");
    this.#e.finish();
    this.#ear = new Ear(sound, this.#e.around(), (notes) => {
      if (notes.length) this.#listener.musical();
      this.#run((e) => notes.forEach((n) => e.note(n.from, n.to, n.pitch, n.strength)));
    });
  }
  /** The sound came later than the rest, as with a video. What is on the screen stays where it is. */
  async hear(sound: AudioBuffer, gone: AbortSignal) {
    const peaks = await peaksOf(sound, gone);
    gone.throwIfAborted();
    this.#run((e) => {
      const [from, to] = [e.goalFrom(), e.goalTo()];
      this.#take(sound, peaks);
      e.play(this.#marker, this.#playing);
      e.show(from, to);
    });
  }
  #browser(): Env {
    return {
      samples: (channel, from, at, count) =>
        required(this.#sound).copyFromChannel(new Float32Array(this.#e.memory.buffer, at, count), channel, from),
      label: (x, seconds, step) =>
        this.#labels.push({ x: x / this.#scale, y: 0, text: clock(seconds, step), color: "" }),
      name: (x, y, pitch) =>
        this.#labels.push({
          x: x / this.#scale,
          y: y / this.#scale,
          text: `${NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`,
          color: this.#css.get(`note ${pitch}`) ?? "",
        }),
      event: (kind, index, from, to) => {
        const l = this.#listener;
        if (kind === 0) l.seek(from);
        else if (kind === 1) l.select(index);
        else if (kind === 2) l.live({ from: from, to: to });
        else {
          l.live(null);
          if (kind === 3) l.done(index, from, to);
        }
      },
    };
  }
  /** Calls the engine. When it stops for good, the page goes on without it. */
  #run<T>(work: (e: Engine) => T): T | undefined {
    if (this.#over) return;
    try {
      const got = work(this.#e);
      this.#frame ||= requestAnimationFrame(this.#draw);
      this.#tell();
      return got;
    } catch {
      this.close();
      this.#listener.failed();
      return;
    }
  }
  /** For tests, which wait for this as a person does. */
  #tell() {
    const moving = this.#e.moving() ? "yes" : "",
      told = this.#canvas.dataset;
    if (told.moving !== moving) told.moving = moving;
  }
  #draw = () => {
    this.#frame = 0;
    if (this.#over) return;
    this.#labels = [];
    const now = performance.now(),
      // After a pause of the browser it goes on where it was, and does not jump.
      more = this.#run((e) => e.step(this.#then ? Math.min(0.05, (now - this.#then) / 1000) : 0));
    this.#then = more || this.#playing ? now : 0;
    this.#run((e) => {
      if (this.#notes)
        this.#ear?.look({ from: e.goalFrom(), to: e.goalTo(), marker: this.#marker, playing: this.#playing });
      e.draw();
      const labels = this.#labels,
        heard = this.#ear?.done,
        look = this.#look,
        scale = this.#scale,
        view = `${e.from().toFixed(3)} ${e.to().toFixed(3)}`;
      const presented = () => {
        const spans = this.#ruler.children as HTMLCollectionOf<HTMLElement>;
        while (spans.length < labels.length) this.#ruler.append(document.createElement("span"));
        while (spans.length > labels.length) spans[spans.length - 1].remove();
        labels.forEach(({ x, y, text, color }, n) => {
          const s = spans[n];
          if (s.textContent !== text) s.textContent = text;
          if (s.style.color !== color) s.style.color = color;
          s.toggleAttribute("data-note", !!color);
          s.className = color && "ml-0.5 rounded-sm bg-card/70 px-0.5! text-[10px] leading-3 font-medium";
          // On whole pixels of the screen, as the lines are. Between them, letters would tremble.
          const whole = (v: number) => Math.floor(v * scale) / scale;
          s.style.transform = `translate(${whole(x)}px, ${whole(y)}px)`;
        });
        // What is on the screen, for tests: nobody can read it from a canvas.
        const told = this.#canvas.dataset;
        told.view = view;
        told.look = look;
        told.notes = labels.flatMap((l) => (l.color ? [l.text] : [])).join(" ");
        told.heard = heard ? "yes" : "";
      };
      if (this.#canvas.width && this.#canvas.height)
        this.#device?.draw({ presented, strokes: new Uint8Array(e.memory.buffer, e.strokes(), e.strokeBytes()) });
    });
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    if (this.#over) return;
    const e = this.#e,
      [from, to, lost] = [e.goalFrom(), e.goalTo(), e.lost()];
    if (more) this.#frame = requestAnimationFrame(this.#draw);
    const viewed = `${from} ${to} ${lost}`;
    if (viewed !== this.#viewed) {
      this.#viewed = viewed;
      this.#listener.viewed(from, to, lost);
    }
  };
  /** `width` and `height` are in pixels of the screen, so that a column of the picture is one of them. */
  resize(width: number, height: number, scale: number) {
    this.#scale = scale;
    this.#canvas.width = width;
    this.#canvas.height = height;
    this.#run((e) => e.resize(width, height, scale));
    cancelAnimationFrame(this.#frame);
    this.#draw(); // now, because the new size has emptied the canvas
  }
  colors(all: Record<Color, string>) {
    const swatch = document.createElement("canvas");
    swatch.width = swatch.height = 1;
    const one = required(swatch.getContext("2d", { willReadFrequently: true }));
    this.#run((e) =>
      COLORS.forEach((name, n) => {
        this.#css.set(name, all[name]);
        one.clearRect(0, 0, 1, 1);
        one.fillStyle = all[name];
        one.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = one.getImageData(0, 0, 1, 1).data;
        e.color(n, (r | (g << 8) | (b << 16) | (a << 24)) >>> 0);
      }),
    );
  }
  sections(all: { from: number; to: number }[], chosen: number, edit: boolean) {
    this.#run((e) => {
      e.edit(edit);
      e.sections(all.length);
      all.forEach((s, n) => e.section(n, s.from, s.to));
      e.select(chosen);
    });
  }
  /** Whether the person wants things to stand still. Then the view jumps instead of gliding. */
  calm = (on: boolean) => this.#run((e) => e.calm(on));
  look({ look, notes }: Taste) {
    this.#notes = notes;
    this.#look = look;
    this.#run((e) => e.look(LOOKS.indexOf(look), notes));
  }
  // Who decides what is on the screen is written at the head of native/src/timeline.hpp.
  /** Where the sound is, for every picture while it plays. */
  play(seconds: number, playing: boolean) {
    this.#marker = seconds;
    this.#playing = playing;
    this.#run((e) => e.play(seconds, playing));
  }
  /** The marker was put there, or playing began there. It will be on the screen. */
  placed(seconds: number, playing: boolean) {
    this.#marker = seconds;
    this.#run((e) => e.placed(seconds, playing));
  }
  /** For a button. The view goes on belonging to whom it did. */
  closer = (factor: number) => this.#run((e) => e.closer(factor));
  zoom = (factor: number, x: number) => this.#run((e) => e.zoom(factor, x * this.#scale));
  pan = (by: number) => this.#run((e) => e.pan(by * this.#scale));
  go = (from: number, to: number) => this.#run((e) => e.go(from, to));
  /** As it was before, at once. */
  restore = (from: number, to: number, marker: number) =>
    this.#run((e) => {
      this.#marker = marker;
      e.play(marker, false);
      e.show(from, to);
    });
  /** Shows a part of the recording, unless all of it is on the screen. */
  reveal = (from: number, to: number) =>
    this.#run((e) => {
      const room = Math.max(e.goalTo() - e.goalFrom(), (to - from) * 1.2);
      if (from < e.goalFrom() || to > e.goalTo()) e.go((from + to - room) / 2, (from + to + room) / 2);
    });
  get view(): [from: number, to: number] {
    return this.#run((e) => [e.goalFrom(), e.goalTo()] as [number, number]) ?? [0, 0];
  }
  down = (id: number, x: number, y: number, touch: boolean) =>
    this.#run((e) => e.down(id, x * this.#scale, y * this.#scale, touch));
  move = (id: number, x: number, y: number) => this.#run((e) => e.move(id, x * this.#scale, y * this.#scale));
  up = (id: number, cancelled: boolean) => this.#run((e) => e.up(id, cancelled));
  onEdge = (x: number, y: number) => !!this.#run((e) => e.onEdge(x * this.#scale, y * this.#scale));
  grabs = (x: number, y: number) => !!this.#run((e) => e.grabs(x * this.#scale, y * this.#scale));
  close() {
    if (this.#over) return;
    this.#over = true;
    this.#ear?.close();
    cancelAnimationFrame(this.#frame);
    this.#ruler.replaceChildren();
    this.#device?.close();
  }
}

let recordings = 0;
/** Has the waveform of a recording worked out, a buffer for each channel. */
async function peaksOf(sound: AudioBuffer, gone: AbortSignal): Promise<ArrayBuffer[]> {
  const { numberOfChannels: channels, length: samples, sampleRate: rate } = sound,
    id = ++recordings,
    piece = 1 << 18,
    sent: Promise<void>[] = [];
  await ask("record", { id, channels, samples, rate });
  try {
    for (let c = 0; c < channels; c++)
      for (let at = 0; at < samples; at += piece) {
        const data = new Float32Array(Math.min(piece, samples - at));
        sound.copyFromChannel(data, c, at);
        sent.push(ask("samples", { id, channel: c, data }, [data.buffer]));
        // A few are on their way at a time. The page can draw in between, and the memory stays small.
        if (sent.length > 4) await sent.shift();
        gone.throwIfAborted();
      }
    await Promise.all(sent);
    return await ask("peaks", { id });
  } catch (e) {
    ask("forget", { id }).catch(console.error);
    throw e;
  }
}

/** Such as 1:02.50. `step` says how fine it has to be. */
export function clock(seconds: number, step = 0.001): string {
  const digits = step >= 1 ? 0 : Math.min(6, Math.ceil(-Math.log10(step) - 1e-9)),
    unit = 10 ** digits,
    all = Math.round(seconds * unit),
    whole = Math.floor(all / unit),
    pad = (n: number) => String(n).padStart(2, "0"),
    h = Math.floor(whole / 3600),
    m = Math.floor(whole / 60) % 60;
  const rest = digits ? `.${String(all % unit).padStart(digits, "0")}` : "";
  return `${h ? `${h}:${pad(m)}` : m}:${pad(whole % 60)}${rest}`;
}
/** Reads 62.5, 1:02.5 and 0:01:02.5. */
export function seconds(text: string): number | undefined {
  if (!/^\s*(\d+:){0,2}\d+([.,]\d*)?\s*$/.test(text)) return;
  return text
    .replace(",", ".")
    .split(":")
    .reduce((all, part) => all * 60 + +part, 0);
}
