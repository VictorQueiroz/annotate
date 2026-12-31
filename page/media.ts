import { useEffectEvent } from "react";
import { required } from "../src/required.ts";
// Files of a task. A file is shown only after a check that it is the one the task is about.
import { useEffect, useState } from "react";
import type { Detail } from "../src/api";
import { rateOf, sha256 } from "./engine";
import { reload } from "./connection";

export interface Loaded {
  /** Left out for a video that has not been downloaded. It plays from the server, piece by piece. */
  blob?: Blob;
  /** An address for it. With `blob`, one that only this page has. */
  url: string;
  /** The SHA-256 of its content. Without one, nothing about it is kept. */
  sum?: string;
  /** Downloads a video as a whole. Left out for one that is too large to be held. */
  whole?: (gone: AbortSignal) => Promise<Loaded>;
  /** Gets only the sound of a video. Null when it has none, undefined when the server cannot take it out. */
  sound?: () => Promise<Loaded | null | undefined>;
}
interface Entry {
  got: Promise<Loaded>;
  size: number;
  uses: number;
}
const MOST = 400 << 20;
const entries = new Map<string, Entry>();
function tidy() {
  let size = entries.values().reduce((n, e) => n + e.size, 0);
  for (const [sum, e] of entries) {
    if (size <= MOST) return;
    if (e.uses || !e.size) continue;
    entries.delete(sum);
    size -= e.size;
    e.got.then((f) => f.blob && URL.revokeObjectURL(f.url)).catch(() => {});
  }
}
/** The file is not what the task is about any more. */
export class Changed extends Error {}

export const address = (d: Pick<Detail, "job" | "id" | "material">, n: number) =>
  `/api/v2/jobs/${encodeURIComponent(d.job)}/tasks/${encodeURIComponent(d.id)}/media/${n}?material=${d.material}`;

const coarse = () => matchMedia("(pointer: coarse)").matches;
/** Asks for one byte, to learn how large a file is. */
async function sizeOf(at: string): Promise<number> {
  const r = await fetch(at, { cache: "no-store", headers: { range: "bytes=0-0" } });
  await r.body?.cancel();
  if (r.status === 409) throw new Changed("This task has changed");
  if (!r.ok) throw new Error("The file did not arrive");
  return Number(r.headers.get("content-range")?.split("/")[1] ?? 0);
}

function get(d: Detail, n: number): Entry {
  const sum = d.files[n],
    known = entries.get(sum);
  if (known) {
    entries.delete(sum); // to the end, as the last one used
    entries.set(sum, known);
    return known;
  }

  const bring = async (signal?: AbortSignal): Promise<Loaded> => {
    const r = await fetch(address(d, n), { cache: "no-store", signal });
    if (r.status === 409) throw new Changed("This task has changed");
    if (!r.ok)
      throw new Error(
        ((await r.json().catch(() => undefined)) as { error?: string } | undefined)?.error ?? "The file did not arrive",
      );
    const blob = await r.blob(),
      // Without the engine, as in a locked down browser, the server's check has to do. It made one for this request.
      real = await sha256(blob).catch(() => sum);
    if (real !== sum) throw new Changed("A file is not the one this task was made for");
    entry.size = blob.size;
    tidy();
    return { blob, url: URL.createObjectURL(blob), sum };
  };
  let heard: Promise<Loaded | null | undefined> | undefined;
  const sound = () => {
    if (!heard) {
      heard = (async () => {
        const [path, query] = address(d, n).split("?"),
          r = await fetch(`${path}/sound?${query}`, { cache: "no-store" });
        if (r.status === 204) return null;
        if (r.status === 415) return;
        if (r.status === 409) throw new Changed("This task has changed");
        if (!r.ok) throw new Error("The sound did not arrive");
        const blob = await r.blob();
        return { blob, url: URL.createObjectURL(blob) };
      })();
      heard.catch(() => (heard = undefined));
    }
    return heard;
  };
  /** A video plays from the server at once. The rest of it comes later. */
  const film = async (): Promise<Loaded> => {
    // The server has compared its content with the task for this request, and does so for every piece of it.
    const size = await sizeOf(address(d, n)),
      file: Loaded = { url: address(d, n), sum, sound };
    let work: Promise<Loaded> | undefined, by: AbortSignal | undefined;
    if (size <= (coarse() ? 60 : 200) << 20)
      file.whole = (gone) => {
        if (work && !by?.aborted) return work;
        by = gone;
        const mine = (work = bring(gone).then((f) => ({ ...f, sound })));
        mine.then(
          () => (entry.got = mine),
          () => work === mine && (work = undefined),
        );
        return mine;
      };
    return file;
  };
  const entry: Entry = { got: d.task?.media?.[n]?.type === "video" ? film() : bring(), size: 0, uses: 0 };
  entry.got.catch(() => entries.get(sum) === entry && entries.delete(sum));
  entries.set(sum, entry);
  return entry;
}
/** One file of a task, for something other than the screen. */
export const fileOf = (d: Detail, n: number) => get(d, n).got;
/**
 * What has the sound of a video. Null when it has none, and undefined when only the whole video has it and that is not
 * here.
 */
export async function soundIn(file: Loaded): Promise<Loaded | null | undefined> {
  const got = await file.sound?.();
  return got === undefined && file.blob ? file : got;
}
/** Gets the pictures of the next tasks, so they are there at once, and also without a connection. */
export const ahead = (d: Detail) => {
  for (const next of d.next.slice(0, 3))
    next.task?.media?.forEach((m, n) => {
      if (m.type === "image" && next.files[n]) get(next, n).got.catch(() => {});
    });
};

export type Got = { file: Loaded } | { problem: string; changed: boolean } | null;
/** One file of a task. Null while it is on its way. */
export function useFile(d: Detail, n: number, online: boolean): Got {
  const [got, setGot] = useState<Got>(null);
  const sum = d.files[n];
  const load = useEffectEvent(() => get(d, n).got);
  const ready = !!got && "file" in got && got.file.sum === sum;
  useEffect(() => {
    if (ready) return;
    let gone = false;
    load().then(
      (file) => gone || setGot({ file }),
      (e) => {
        if (gone) return;
        setGot({
          problem: e instanceof TypeError ? "The file did not arrive" : e instanceof Error ? e.message : String(e),
          changed: e instanceof Changed,
        });
        // The server knows what the task is now.
        if (e instanceof Changed) reload();
      },
    );
    return () => {
      gone = true;
    };
    // It tries again when the connection is back.
  }, [sum, online, ready]);
  // What is on the screen stays in the memory.
  useEffect(() => {
    const entry = got && "file" in got ? entries.get(sum) : undefined;
    if (!entry) return;
    entry.uses++;
    return () => {
      entry.uses--;
    };
  }, [got, sum]);
  return got;
}

const decoded = new WeakMap<Blob, Promise<AudioBuffer | null>>();
/** How long a file plays, as far as its head says. */
export async function lengthOf(url: string) {
  const a = new Audio();
  waiting.add(a);
  try {
    return await new Promise<number>((done, fail) => {
      a.preload = "metadata";
      a.onloadedmetadata = () => done(a.duration);
      a.onerror = () => fail(new Error("This browser cannot play the recording"));
      a.src = url;
    });
  } finally {
    waiting.delete(a);
  }
}
/** WebKit forgets an element that is on no page and that only its own events would lead back to. */
const waiting = new Set<HTMLAudioElement>();
/**
 * All samples of a recording, as they are in the file. Null when they would not fit into the memory: a phone has far
 * less than the samples of an hour need.
 */
export function decode({ blob, url }: Loaded): Promise<AudioBuffer | null> {
  if (!blob) return Promise.resolve(null);
  let work = decoded.get(blob);
  if (!work)
    decoded.set(
      blob,
      (work = (async () => {
        const rate = (await rateOf(blob).catch(() => 0)) || 48000,
          length = await lengthOf(url).catch(() => 0),
          most = coarse() ? 400e6 : 1.5e9;
        if (Number.isFinite(length) && length * rate * 2 * 4 > most) return null;
        // The browser converts to the rate of the context. With the file's own rate there is nothing to convert.
        for (const r of new Set([rate, 48000]))
          try {
            return await new OfflineAudioContext(1, 1, r).decodeAudioData(await blob.arrayBuffer());
          } catch {
            // This browser may not know the rate, or not the format.
          }
        return null;
      })()),
    );
  return work;
}

/** What plays a recording. Only one of them plays at a time. */
export interface Player {
  readonly seconds: number;
  readonly playing: boolean;
  now(): number;
  seek(to: number): void;
  play(from?: number, to?: number): void;
  stop(): void;
}
/** Why a player says that something changed. `play` is also a jump while it plays. */
export type Change = "play" | "seek" | "stop";
let current: Player | undefined, output: AudioContext | undefined;
/** What plays through `output`, and when the system last took the sound away from it. */
let sounding: Player | undefined,
  last = -Infinity,
  /** Whether it was heard since Play. Before that, the page itself may have suspended it. */
  heard = false;
/**
 * The system can take the sound away, for a call or for another app. Once, the page asks for it back. When that does not
 * help it says that it has stopped, so nobody waits in front of a marker that stands still.
 */
function taken() {
  const p = sounding;
  if (required(output).state === "running") {
    heard = true;
    return;
  }
  if (!p?.playing || !heard) return;
  const now = performance.now();
  if (now - last < 1000) return p.stop();
  last = now;
  required(output)
    .resume()
    .catch(() => {});
  setTimeout(() => sounding === p && p.playing && required(output).state !== "running" && p.stop(), 1000);
}
/** Opens the way to the loudspeaker. */
function speaker(): AudioContext {
  if (!output) {
    output = new AudioContext();
    output.onstatechange = taken;
    if (output.state === "running") output.suspend().catch(console.error);
  }
  return output;
}
function begin(p: Player) {
  if (current !== p) current?.stop();
  current = p;
  // Without this, an iPhone in silent mode plays nothing.
  const session = (navigator as { audioSession?: { type: string } }).audioSession;
  if (session) session.type = "playback";
}
/** Plays the samples that are on the screen, so a section begins and ends with the exact sample. */
export function samplePlayer(sound: AudioBuffer, changed: (why: Change) => void): Player {
  if (!output) {
    // In Chromium, the first one holds up the page for up to half a second while it starts its part for sound. A look at
    // the devices starts it too, and holds up nothing. It asks for no permission.
    if ("userAgentData" in navigator && navigator.mediaDevices)
      navigator.mediaDevices
        .enumerateDevices()
        .catch(() => {})
        .then(speaker)
        .catch(console.error);
    else speaker();
  }
  let at = 0,
    began = 0,
    end = sound.duration,
    source: AudioBufferSourceNode | undefined;
  const halt = () => {
    if (!source) return;
    source.onended = null;
    source.stop();
    source.disconnect();
    source = undefined;
  };
  const player: Player = {
    seconds: sound.duration,
    get playing() {
      return !!source;
    },
    now: () =>
      source
        ? Math.min(end, at + Math.max(0, required(output).currentTime - began - (required(output).outputLatency || 0)))
        : Math.min(at, sound.duration),
    seek(to) {
      if (source) return player.play(to);
      at = to;
      changed("seek");
    },
    play(from = player.now(), to = sound.duration) {
      halt();
      begin(player);
      const output = speaker();
      sounding = player;
      heard = output.state === "running";
      output.resume().catch(() => player.stop());
      at = from >= sound.duration - 0.01 ? 0 : from;
      end = Math.max(at, Math.min(to, sound.duration));
      source = output.createBufferSource();
      source.buffer = sound;
      source.connect(output.destination);
      source.onended = () => {
        halt();
        at = end;
        changed("stop");
      };
      began = output.currentTime;
      source.start(0, at, end - at);
      changed("play");
    },
    stop() {
      at = player.now();
      halt();
      changed("stop");
    },
  };
  return player;
}
/** How long a video plays, once its head has arrived. */
export const headOf = (v: HTMLVideoElement) =>
  new Promise<number>((done, fail) => {
    if (v.readyState >= v.HAVE_METADATA) return done(v.duration);
    const no = () => fail(new Error("This browser cannot play the video"));
    if (v.error) return no();
    v.addEventListener("loadedmetadata", () => done(v.duration), { once: true });
    v.addEventListener("error", no, { once: true });
  });
/**
 * Goes on with the downloaded copy of a video, where every place is there at once and no server is needed. It waits until
 * the video stands still, and its picture stays on the screen meanwhile.
 */
export async function swap(v: HTMLVideoElement, url: string, gone: AbortSignal) {
  const one = (...names: string[]) =>
    new Promise<void>((done) =>
      names.forEach((n) => v.addEventListener(n, () => done(), { once: true, signal: gone })),
    );
  while (!v.error && (!v.paused || v.seeking)) await one("pause", "seeked", "error");
  if (gone.aborted) return;
  const at = v.currentTime,
    still = document.createElement("canvas");
  if (v.readyState >= v.HAVE_CURRENT_DATA) {
    still.width = v.videoWidth;
    still.height = v.videoHeight;
    still.getContext("2d")?.drawImage(v, 0, 0);
    still.className = "pointer-events-none absolute inset-0 size-full";
    v.after(still);
  }
  v.src = url;
  v.currentTime = at;
  // A phone may load no picture before the video plays, so the old one stays for as long as that takes.
  await Promise.race([
    one("seeked", "playing"),
    new Promise<void>((done) => v.requestVideoFrameCallback?.(() => done())),
  ]);
  still.remove();
}
/** For videos, and for recordings that are too long to be decoded as a whole. */
export function filePlayer(a: HTMLMediaElement, length: number, changed: (why: Change) => void): Player {
  let end: number | undefined;
  a.onended = a.onpause = () => changed("stop");
  const player: Player = {
    seconds: length,
    get playing() {
      return !a.paused;
    },
    now() {
      if (end !== undefined && !a.paused && a.currentTime >= end) {
        a.pause();
        a.currentTime = end; // it is always found a little late
      }
      return a.currentTime;
    },
    seek(to) {
      end = undefined;
      a.currentTime = to;
      changed(a.paused ? "seek" : "play");
    },
    play(from, to) {
      begin(player);
      end = to;
      if (from !== undefined) a.currentTime = from;
      a.play().catch(() => {});
      changed("play");
    },
    stop: () => a.pause(),
  };
  return player;
}

/**
 * The time of a player for each picture. A sound card tells its time in steps, which would make a view that follows it
 * tremble. This goes on evenly between them. After Play or a jump, the sound needs a moment to the loudspeaker, a
 * quarter of a second for some headphones. The marker waits for it. While it plays it never goes back: when it is
 * ahead, it waits as well. A jump makes a new one of these.
 */
export function evenly(player: Player): () => number {
  const first = player.now();
  let was = performance.now(),
    at = first,
    begun = false;
  return () => {
    const now = performance.now(),
      real = player.now(),
      next = at + (now - was) / 1000,
      off = real - next;
    was = now;
    begun ||= real !== first;
    if (!player.playing || !begun) at = real;
    else if (Math.abs(off) < 0.08) at = Math.min(next + off * 0.08, player.seconds);
    else if (off > 0 || at - real > 0.5) at = real;
    return at;
  };
}
