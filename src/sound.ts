import { required } from "./required.ts";
// Takes the sound out of a video, as the file has it: nothing is decoded or converted. The sound is a small part of a
// video, so a page can have its waveform long before all of the picture has come. MP4 and MOV files work.
import type { Part } from "./storage.ts";

export interface Sound {
  /** The beginning of a new file. What `parts` name of the video comes after it. */
  head: Buffer;
  parts: Part[];
  size: number;
}
type Reader = (part: Part) => Promise<Uint8Array>;
interface Box {
  type: string;
  /** Where it begins, where its content does, and where it ends. */
  at: number;
  from: number;
  to: number;
}
/** A list of samples that is larger than this belongs to no video that people annotate. */
const MOST = 128 << 20;

/** The next box. Undefined when there is none that makes sense. */
function boxAt(b: Buffer, at: number, end: number, base = 0): Box | undefined {
  if (at + 8 > b.length) return;
  let size = b.readUInt32BE(at),
    from = at + 8;
  if (size === 1) {
    if (at + 16 > b.length) return;
    size = Number(b.readBigUInt64BE(at + 8));
    from = at + 16;
  } else if (size === 0) size = end - base - at;
  if (size < from - at || base + at + size > end) return;
  return { type: b.toString("latin1", at + 4, at + 8), at: base + at, from: base + from, to: base + at + size };
}
function inside(b: Buffer, box: Pick<Box, "from" | "to">): Box[] {
  const out: Box[] = [];
  for (let at = box.from; at < box.to;) {
    const next = boxAt(b, at, box.to);
    if (!next) break;
    out.push(next);
    at = next.to;
  }
  return out;
}
const find = (b: Buffer, box: Pick<Box, "from" | "to"> | undefined, ...path: string[]): Box | undefined =>
  path.reduce<Pick<Box, "from" | "to"> | undefined>(
    (in_, type) => in_ && inside(b, in_).find((x) => x.type === type),
    box,
  ) as Box | undefined;
function box(type: string, ...content: Uint8Array[]) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + content.reduce((n, c) => n + c.length, 0));
  head.write(type, 4, "latin1");
  return Buffer.concat([head, ...content]);
}

/** The number of bytes in each chunk of a track, in order. */
function chunkSizes(b: Buffer, stbl: Box, chunks: number): number[] {
  const stsz = find(b, stbl, "stsz"),
    stsc = find(b, stbl, "stsc");
  if (!stsz || !stsc) throw new Error("the video has no list of its samples");
  const each = b.readUInt32BE(stsz.from + 4),
    samples = b.readUInt32BE(stsz.from + 8),
    runs = b.readUInt32BE(stsc.from + 4),
    sizes: number[] = [];
  let sample = 0;
  for (let run = 0; run < runs; run++) {
    const at = stsc.from + 8 + run * 12,
      first = b.readUInt32BE(at),
      many = b.readUInt32BE(at + 4),
      next = run + 1 < runs ? b.readUInt32BE(at + 12) : chunks + 1;
    if (first !== sizes.length + 1 || next <= first || next > chunks + 1) throw new Error("the video is damaged");
    for (let chunk = first; chunk < next; chunk++) {
      let size = 0;
      for (const end = Math.min(samples, sample + many); sample < end; sample++)
        size += each || b.readUInt32BE(stsz.from + 12 + sample * 4);
      sizes.push(size);
    }
  }
  if (sizes.length !== chunks) throw new Error("the video is damaged");
  return sizes;
}

/** Null for a video without sound. Undefined when this cannot tell, as with a WebM file. */
export async function soundOf(read: Reader, size: number): Promise<Sound | null | undefined> {
  let ftyp: Buffer | undefined, moov: Buffer | undefined;
  for (let at = 0; at < size && !moov;) {
    const next = boxAt(Buffer.from(await read({ from: at, to: Math.min(size, at + 16) })), 0, size, at);
    // Files of this kind begin with one of these.
    if (!next || (at === 0 && !["ftyp", "wide", "free", "skip", "mdat", "moov"].includes(next.type))) return;
    if (next.type === "ftyp" || next.type === "moov") {
      if (next.to - next.at > MOST) return;
      const whole = Buffer.from(await read({ from: next.at, to: next.to }));
      if (next.type === "ftyp") ftyp = whole;
      else moov = whole;
    }
    at = next.to;
  }
  const top = moov && boxAt(moov, 0, moov.length);
  if (!moov || !top) return;
  // One in fragments has its samples elsewhere, and a compressed list cannot be read.
  const parts = inside(moov, top);
  if (parts.some((p) => p.type === "mvex" || p.type === "cmov")) return;
  const tracks = parts
    .filter((p) => p.type === "trak")
    .flatMap((trak) => {
      const hdlr = find(moov, trak, "mdia", "hdlr"),
        stsd = find(moov, trak, "mdia", "minf", "stbl", "stsd");
      if (!hdlr || moov.toString("latin1", hdlr.from + 8, hdlr.from + 12) !== "soun" || !stsd) return [];
      return [{ trak, format: moov.toString("latin1", stsd.from + 12, stsd.from + 16) }];
    });
  // An iPhone adds a second track for sound in space, which browsers cannot play.
  const track = tracks.find((t) => t.format === "mp4a") ?? tracks.find((t) => t.format !== "apac");
  if (!track) return null;
  const stbl = required(find(moov, track.trak, "mdia", "minf", "stbl")),
    list = inside(moov, stbl).find((x) => x.type === "stco" || x.type === "co64");
  if (!list) return;
  const chunks = moov.readUInt32BE(list.from + 4);
  if (!chunks) return null;
  const sizes = chunkSizes(moov, stbl, chunks),
    where = sizes.map((s, n): Part => {
      const from =
        list.type === "stco"
          ? moov.readUInt32BE(list.from + 8 + n * 4)
          : Number(moov.readBigUInt64BE(list.from + 8 + n * 8));
      if (from + s > size) throw new Error("the video is not complete");
      return { from, to: from + s };
    }),
    total = sizes.reduce((a, b) => a + b, 0);
  if (total > 0xf0000000) return;

  /** The same box with only this track, and with the new places of its chunks. */
  const again = (b: Box, places: Buffer): Buffer => {
    if (b === top)
      return box("moov", ...parts.flatMap((p) => (p === track.trak ? [again(p, places)] : p.type === "mvhd" ? [moov.subarray(p.at, p.to)] : []))); // prettier-ignore
    if (b.type === "stco" || b.type === "co64") return places;
    if (!["trak", "mdia", "minf", "stbl"].includes(b.type)) return moov.subarray(b.at, b.to);
    return box(b.type, ...inside(moov, b).flatMap((x) => (x.type === "tref" ? [] : [again(x, places)])));
  };
  const places = Buffer.alloc(16 + chunks * 4);
  places.writeUInt32BE(places.length);
  places.write("stco", 4, "latin1");
  places.writeUInt32BE(chunks, 12);
  const start = (ftyp?.length ?? 0) + again(top, places).length + 8;
  let to = start;
  sizes.forEach((s, n) => {
    places.writeUInt32BE(to, 16 + n * 4);
    to += s;
  });
  const data = Buffer.alloc(8);
  data.writeUInt32BE(8 + total);
  data.write("mdat", 4, "latin1");
  return { head: Buffer.concat([...(ftyp ? [ftyp] : []), again(top, places), data]), parts: where, size: to };
}

const PIECE = 4 << 20,
  GAP = 64 << 10;
/** The bytes of all parts, in order. Parts that are close to each other are read at once. */
export async function* bytesOf(read: Reader, parts: Part[]): AsyncGenerator<Buffer> {
  for (let n = 0; n < parts.length;) {
    const { from } = parts[n];
    let { to } = parts[n],
      end = n + 1;
    if (to - from > PIECE) {
      for (let at = from; at < to; at += PIECE) yield whole(await read({ from: at, to: Math.min(to, at + PIECE) }), Math.min(PIECE, to - at)); // prettier-ignore
      n++;
      continue;
    }
    for (let p = parts[end]; p && p.from >= to && p.from - to < GAP && p.to - from <= PIECE; p = parts[++end])
      to = p.to;
    const data = whole(await read({ from, to }), to - from);
    yield Buffer.concat(parts.slice(n, end).map((p) => data.subarray(p.from - from, p.to - from)));
    n = end;
  }
}
/** It may have become shorter meanwhile. */
function whole(data: Uint8Array, size: number): Buffer {
  if (data.length !== size) throw new Error("the video became shorter");
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}
