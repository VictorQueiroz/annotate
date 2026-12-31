// What the engine offers, and how to begin one. It is the same on the page and beside it, in worker.ts.
export interface Engine {
  memory: WebAssembly.Memory;
  _initialize(): void;
  /** An address with this much room, for what is handed over. */
  room(size: number): number;
  hit(x: number, y: number, w: number, h: number, atX: number, atY: number): number;
  during(from: number, to: number, at: number): number;
  mark(start: number, stop: number): number;
  region(mode: number, x: number, y: number, w: number, h: number, dx: number, dy: number): number;
  shaStart(): void;
  shaAdd(size: number): void;
  shaEnd(): number;
  rate(size: number): number;
  strokes(): number;
  strokeBytes(): number;
  record(channels: number, samples: number, rate: number, seconds: number): void;
  read(channel: number, count: number): void;
  peaks(channel: number): number;
  peaksSize(channel: number): number;
  take(channel: number, size: number): number;
  finish(): void;
  listen(count: number, rate: number, before: number, length: number): void;
  around(): number;
  resize(width: number, height: number, scale: number): void;
  color(which: number, abgr: number): void;
  look(look: number, notes: boolean): void;
  note(from: number, to: number, pitch: number, strength: number): void;
  edit(on: boolean): void;
  sections(count: number): void;
  section(index: number, from: number, to: number): void;
  select(index: number): void;
  calm(on: boolean): void;
  play(seconds: number, playing: boolean): void;
  placed(seconds: number, playing: boolean): void;
  go(from: number, to: number): void;
  show(from: number, to: number): void;
  closer(factor: number): void;
  zoom(factor: number, x: number): void;
  pan(by: number): void;
  lost(): number;
  moving(): number;
  from(): number;
  to(): number;
  goalFrom(): number;
  goalTo(): number;
  down(id: number, x: number, y: number, touch: boolean): void;
  move(id: number, x: number, y: number): void;
  up(id: number, cancelled: boolean): void;
  step(time: number): number;
  onEdge(x: number, y: number): number;
  grabs(x: number, y: number): number;
  draw(): void;
}
export type Env = Record<string, (...n: number[]) => unknown>;
export async function instance(module: WebAssembly.Module, env: Env = {}): Promise<Engine> {
  const wanted = WebAssembly.Module.imports(module).map((i) => [i.name, env[i.name] ?? (() => 0)] as const),
    e = (await WebAssembly.instantiate(module, { env: Object.fromEntries(wanted) })).exports as WebAssembly.Exports &
      Engine;
  e._initialize();
  return e;
}
/** Puts bytes into the engine, for the next call. Returns how many there are. */
export function hand(e: Engine, data: ArrayBufferView): number {
  const at = e.room(data.byteLength); // it can move the memory, so the view comes after it
  new Uint8Array(e.memory.buffer, at, data.byteLength).set(
    new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
  );
  return data.byteLength;
}
