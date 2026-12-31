import { useEffectEvent } from "react";
import { required } from "../src/required.ts";
import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  AudioWaveform,
  Loader,
  Maximize,
  Music,
  Pause,
  Play,
  Spline,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { Region, Section } from "../src/jobs";
import { clock, NOTES, Wave, type Color } from "./engine";
import { prepare } from "./beside";
import { instance, type Engine } from "./instance";
import { Film, type Box } from "./film";
import { listen } from "./gestures";
import {
  decode,
  evenly,
  filePlayer,
  headOf,
  lengthOf,
  samplePlayer,
  soundIn,
  swap,
  type Change,
  type Loaded,
  type Player,
} from "./media";
import { keepPlace, keepTaste, LOOKS, placeOf, taste, type Taste } from "./places";

/** With `region: undefined`, a section loses its region. Without the key, it keeps it. */
type Span = Pick<Section, "from" | "to" | "region">;
export interface Editing {
  value: Span[];
  chosen: number;
  choose(index: number): void;
  /** Goes up when the chosen section has to be on the screen. Not when it was chosen or drawn there. */
  asked: number;
  /** An index after the last one means a new section. `drawn` means on the waveform. */
  put(index: number, section: Span, drawn?: boolean): void;
  remove(index: number): void;
  /** Whether the person can select a region of the picture for a section. */
  regions?: boolean;
  /** Told whether there is a region that has no section yet. */
  onBegun?(on: boolean): void;
}
/** Whether a section is there at a time. Players round the time that they are sent to. */

const COLORS: Record<Color, string> = {
  // Each note has its own. The twelve go once around the colour circle, and each octave is lighter than the one below.
  ...(Object.fromEntries(
    NOTES.map((n) => [
      `note ${n}`,
      `oklch(calc(var(--note) + ${((Math.floor(n / 12) - 5) * 0.045).toFixed(3)}) 0.15 ${25 + (n % 12) * 30})`,
    ]),
  ) as Record<`note ${number}`, string>),
  wave: "color-mix(in oklab, var(--foreground) 38%, transparent)",
  loud: "color-mix(in oklab, var(--foreground) 80%, transparent)",
  section: "color-mix(in oklab, var(--primary) 16%, transparent)",
  chosen: "color-mix(in oklab, var(--primary) 32%, transparent)",
  edge: "var(--primary)",
  playhead: "var(--destructive)",
  grid: "var(--border)",
  shade: "color-mix(in oklab, var(--background) 72%, transparent)",
};
/** The looks of the waveform, with what each one is called. */
const LOOK: Record<Taste["look"], [icon: ReactNode, name: string]> = {
  exact: [<AudioWaveform key="exact" />, "exact"],
  smooth: [<Spline key="smooth" />, "smooth"],
  bars: [<AudioLines key="bars" />, "bars"],
};
/** A canvas knows nothing of variables, so an element works the colours out. */
function colorsAt(at: HTMLElement): Record<Color, string> {
  const probe = document.createElement("i");
  at.append(probe);
  const out = Object.entries(COLORS).map(([name, color]) => {
    probe.style.color = color;
    return [name, getComputedStyle(probe).color] as const;
  });
  probe.remove();
  return Object.fromEntries(out) as Record<Color, string>;
}

/**
 * A recording with its waveform, or a video with the waveform of its sound below it. With `editing`, a person marks sections on it: by drawing them, or with "Mark" while
 * it plays. `onPlayer` hands out what plays it, and with that its length.
 */
export function Recording(props: {
  file: Loaded;
  video?: boolean;
  name?: string;
  editing?: Editing;
  onPlayer?: (p: Player) => void;
}) {
  const editor = useRef<Engine | null>(null);
  const during = (s: Span, at: number) => !!editor.current?.during(s.from, s.to, at);
  const { file, video, editing } = props,
    what = video ? "video" : "recording";
  const film = useRef<HTMLVideoElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    ruler = useRef<HTMLDivElement>(null),
    time = useRef<HTMLSpanElement>(null),
    wave = useRef<Wave>(null),
    now = useRef<{ editing?: Editing; pending: Region | null }>({ pending: null }),
    going = useRef(() => {});
  const [player, setPlayer] = useState<Player>(),
    [, tick] = useState(0),
    [ready, setReady] = useState(false),
    [flat, setFlat] = useState(false),
    /** The sound of a video, which plays before its waveform is there. */
    [coming, setComing] = useState(false),
    [error, setError] = useState(""),
    [live, setLive] = useState<Span | null>(null),
    [begun, setBegun] = useState<number | null>(null),
    /** A region that was selected before its section. */
    [pending, setPending] = useState<Region | null>(null),
    /** The sections that are there at the marker, as a text, so the page is only drawn again when they change. */
    [here, setHere] = useState(""),
    [lost, setLost] = useState(0),
    [musical, setMusical] = useState(false),
    [like, setLike] = useState(taste);
  now.current = { editing, pending };
  function finish(n: number, span: Span, drawn?: boolean) {
    const { editing, pending } = now.current;
    if (!editing) return;
    const fresh = n >= editing.value.length;
    editing.put(n, fresh && pending ? { ...span, region: pending } : span, drawn);
    if (fresh && pending) discard();
  }
  function discard() {
    setBegun(null);
    setPending(null);
  }
  function prefer(next: Partial<Taste>) {
    const all = { ...like, ...next };
    setLike(all);
    keepTaste(all);
  }

  const onPlayer = useEffectEvent((mine: Player) => props.onPlayer?.(mine));
  const onFinish = useEffectEvent(finish);
  useEffect(() => {
    const gone = new AbortController();
    let mine: Player | undefined,
      watch: ResizeObserver | undefined,
      seen: Span | undefined,
      timer: ReturnType<typeof setTimeout> | undefined;
    // What was on the screen and where the marker stood is kept while the person works, and once more when they leave.
    const keep = () => {
      clearTimeout(timer);
      timer = undefined;
      if (file.sum && mine && seen) keepPlace(file.sum, { ...seen, at: mine.now() });
    };
    const soon = () => (timer ??= setTimeout(keep, mine?.playing ? 1000 : 300));
    going.current = () => {
      soon();
    };
    const hidden = () => document.hidden && keep();
    // Called when it begins to play, stops or goes to another place.
    const changed = (why: Change) => {
      if (why !== "stop" && mine) wave.current?.placed(mine.now(), mine.playing);
      soon();
      tick((n) => n + 1);
    };
    const still = matchMedia("(prefers-reduced-motion: reduce)"),
      calm = () => wave.current?.calm(still.matches);
    const dark = matchMedia("(prefers-color-scheme: dark)"),
      paint = () => canvas.current && wave.current?.colors(colorsAt(required(canvas.current.parentElement)));
    /** Tries until it comes. Undefined when it never will: only a line that broke can be better the next time. */
    const bring = async <T,>(get: () => Promise<T>): Promise<T | undefined> => {
      while (!gone.signal.aborted)
        try {
          return await get();
        } catch (e) {
          if (!(e instanceof TypeError)) return;
          await new Promise((done) => setTimeout(done, 3000));
        }
    };
    /** Shows the sound of a video, and then gets all of it and plays on from that. */
    const rest = async (v: HTMLVideoElement, opened: Promise<Wave | undefined>) => {
      const hear = async (from: Loaded | null | undefined) => {
        const sound = from && !gone.signal.aborted ? await decode(from) : null,
          made = await opened;
        if (sound && !gone.signal.aborted) await made?.hear(sound, gone.signal).catch(() => {});
        if (gone.signal.aborted) return;
        setFlat(!sound);
        setComing(false);
      };
      // The sound is small, so it comes first and alone. Undefined: only the whole video has it.
      const alone = await bring(() => soundIn(file));
      if (alone !== undefined) await hear(alone);
      if (gone.signal.aborted) return;
      const all = file.blob ? file : file.whole && (await bring(() => required(file.whole)(gone.signal)));
      if (gone.signal.aborted) return;
      if (all?.blob && !file.blob) swap(v, all.url, gone.signal).catch(console.error);
      if (alone === undefined) await hear(all);
    };
    (async () => {
      const long = film.current ? await headOf(film.current) : 0,
        later = !!film.current,
        sound = film.current ? null : await decode(file);
      gone.signal.throwIfAborted();
      setComing(later);
      if (film.current) {
        if (!Number.isFinite(long)) throw new Error("This browser cannot tell how long the video is");
        mine = filePlayer(film.current, long, changed);
      } else if (sound) mine = samplePlayer(sound, changed);
      else {
        const length = await lengthOf(file.url);
        gone.signal.throwIfAborted();
        if (!Number.isFinite(length)) throw new Error("This browser cannot tell how long the recording is");
        mine = filePlayer(new Audio(file.url), length, changed);
      }
      const place = file.sum ? placeOf(file.sum, mine.seconds) : undefined;
      if (place) mine.seek(place.at);
      seen = place ?? { from: 0, to: mine.seconds };
      setFlat(!sound && !later);
      editor.current = await instance(await prepare());
      gone.signal.throwIfAborted();
      setPlayer(mine);
      onPlayer(mine);
      const opened = Wave.open(
        required(canvas.current),
        required(ruler.current),
        sound,
        mine.seconds,
        {
          seek: (s) => required(mine).seek(s),
          select: (n) => now.current.editing?.choose(n),
          live: setLive,
          done: (n, from, to) => onFinish(n, { from, to }, true),
          viewed: (from, to, lost) => {
            setLost(lost);
            if (!seen || (seen.from === from && seen.to === to)) return;
            seen = { from, to };
            soon();
          },
          musical: () => setMusical(true),
          failed: () => ((wave.current = null), setReady(false)),
        },
        gone.signal,
      ).catch(() => undefined);
      if (later) rest(required(film.current), opened).catch(console.error);
      const made = await opened;
      if (!made) return;
      if (gone.signal.aborted) return made.close();
      if (place) made.restore(place.from, place.to, place.at);
      wave.current = made;
      paint();
      calm();
      // The picture has as many pixels as the screen has there. One more or less, and the browser would stretch it, which
      // makes fine lines shimmer.
      const size = (exact?: ResizeObserverSize) => {
        const { left, right, width, height } = required(canvas.current).getBoundingClientRect(),
          dots = devicePixelRatio;
        if (!width) return;
        const across = exact?.inlineSize ?? Math.round(right * dots) - Math.round(left * dots);
        // Not `devicePixelRatio`, which can differ from the size that the browser gives, as on a simulated phone.
        made.resize(across, exact?.blockSize ?? Math.round(height * dots), across / width);
      };
      watch = new ResizeObserver(([e]) => size(e.devicePixelContentBoxSize?.[0]));
      try {
        watch.observe(required(canvas.current), { box: "device-pixel-content-box" });
      } catch {
        watch.observe(required(canvas.current)); // Safari, which does not say when the window goes to a screen with other pixels
        const moved = () => {
          if (gone.signal.aborted) return;
          size();
          matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", moved, {
            once: true,
            signal: gone.signal,
          });
        };
        moved();
      }
      dark.addEventListener("change", paint);
      still.addEventListener("change", calm);
      setReady(true);
    })().catch((e: Error) => gone.signal.aborted || setError(e.message));
    addEventListener("pagehide", keep);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      gone.abort();
      keep();
      removeEventListener("pagehide", keep);
      document.removeEventListener("visibilitychange", hidden);
      watch?.disconnect();
      dark.removeEventListener("change", paint);
      still.removeEventListener("change", calm);
      mine?.stop();
      clearTimeout(timer);
      wave.current?.close();
      wave.current = null;
      setReady(false);
      setMusical(false);
      setComing(false);
      setLost(0);
    };
  }, [file]);
  useEffect(() => wave.current?.look(like), [ready, like]);

  const editable = !!editing;
  const value = editing?.value,
    chosen = editing?.chosen ?? -1;
  useEffect(() => {
    wave.current?.sections(value ?? [], chosen, editable);
  }, [ready, value, chosen, editable]);
  const at = value?.[chosen];
  const reveal = useEffectEvent(() => {
    if (!at) return;
    wave.current?.reveal(at.from, at.to);
    // The picture shows what the person has asked for.
    if (video && player && !player.playing && !during(at, player.now())) player.seek(at.from);
  });
  useEffect(() => reveal(), [ready, editing?.asked]);
  const onBegun = useEffectEvent((value: boolean) => editing?.onBegun?.(value));
  const hasPending = !!pending;
  useEffect(() => onBegun(hasPending), [hasPending]);

  // The time changes with every picture, so it goes past React.
  const playing = !!player?.playing;
  useEffect(() => {
    let frame = 0;
    if (!player) return;
    const at = evenly(player);
    const step = () => {
      const s = at();
      wave.current?.play(s, player.playing);
      if (time.current) time.current.textContent = clock(s, 0.01);
      if (video) setHere((value ?? []).flatMap((v, n) => (v.region && during(v, s) ? [n] : [])).join());
      if (!playing) return;
      going.current();
      frame = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(frame);
  });
  useEffect(() => listen(required(canvas.current), () => wave.current), []);

  function toggle() {
    if (player?.playing) player.stop();
    else player?.play();
  }

  function mark() {
    if (!player || !editing) return;
    const s = player.now();
    if (begun === null) return setBegun(s);
    // A tap at the same place takes it back. A region would be lost by that, so it waits.
    const e = required(editor.current),
      ptr = e.mark(begun, s);
    if (!ptr) return pending ? undefined : setBegun(null);
    setBegun(null);
    const [from, to] = new Float64Array(e.memory.buffer, ptr, 2);
    finish(editing.value.length, { from, to });
  }
  /** A region was drawn: for the chosen section if it has none and is on the screen, or else for a new one. */
  function drawn(region: Region) {
    if (!player || !editing) return;
    const s = player.now();
    if (begun === null && at && !at.region && during(at, s)) return editing.put(chosen, { ...at, region }, true);
    if (begun === null) setBegun(s);
    editing.choose(-1);
    setPending(region);
  }
  const boxes: Box[] = (here ? here.split(",").map(Number) : []).flatMap((n) => {
    const region = value?.[n]?.region;
    return region ? [{ n, region, chosen: n === chosen && !pending }] : [];
  });
  if (pending) boxes.push({ n: -1, region: pending, chosen: true });
  const another = () => prefer({ look: LOOKS[(LOOKS.indexOf(like.look) + 1) % LOOKS.length] });
  function key(e: KeyboardEvent) {
    if (!player || e.ctrlKey || e.metaKey || e.altKey) return;
    const [from, to] = wave.current?.view ?? [0, player.seconds],
      jump = ((to - from) / 100) * (e.shiftKey ? 10 : 1),
      go = (s: number) => player.seek(Math.max(0, Math.min(player.seconds, s)));
    const does: Record<string, () => void> = {
      " ": toggle,
      ArrowLeft: () => go(player.now() - jump),
      ArrowRight: () => go(player.now() + jump),
      Home: () => go(0),
      End: () => go(player.seconds),
      "+": () => wave.current?.closer(2),
      "=": () => wave.current?.closer(2),
      "-": () => wave.current?.closer(0.5),
      "0": () => wave.current?.go(0, player.seconds),
      w: another,
      n: () => prefer({ notes: !like.notes }),
      m: mark,
      Escape: () => (discard(), editing?.choose(-1)),
      Delete: () => chosen >= 0 && editing?.remove(chosen),
      Backspace: () => chosen >= 0 && editing?.remove(chosen),
    };
    if (!does[e.key]) return;
    e.preventDefault();
    does[e.key]();
  }

  if (error)
    return (
      <p role="alert" className="rounded-lg bg-secondary px-3 py-2 text-sm">
        {error}.{" "}
        <a className="underline" href={file.url} download>
          Save the file
        </a>
      </p>
    );
  const tool = "size-11 [&_svg:not([class*='size-'])]:size-5";
  return (
    <div className="space-y-2" role="group" aria-label={props.name ?? (video ? "Video" : "Recording")}>
      {video && (
        <Film
          editor={editor}
          video={film}
          url={file.url}
          coming={!!file.whole}
          boxes={boxes}
          edit={!!editing?.regions && !!player}
          onStart={() => player?.playing && player.stop()}
          onTap={toggle}
          onDraw={drawn}
          onChoose={(n) => n >= 0 && editing?.choose(n)}
          onChange={(n, region) =>
            n < 0 ? setPending(region) : editing?.put(n, { ...required(value)[n], region }, true)
          }
          onRemove={(n) => (n < 0 ? discard() : editing?.put(n, { ...required(value)[n], region: undefined }, true))}
        />
      )}
      <div className="relative h-44 overflow-hidden rounded-lg border bg-card">
        <canvas
          ref={canvas}
          tabIndex={0}
          role="application"
          aria-label={editing ? "Waveform. Draw on it to mark a section" : "Waveform"}
          className="absolute inset-0 size-full touch-pan-y rounded-lg outline-none select-none [-webkit-touch-callout:none] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
          onKeyDown={key}
        />
        <div
          ref={ruler}
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-5 text-[11px] text-muted-foreground tabular-nums *:absolute *:top-0.5 *:pl-1"
        />
        {ready && !!lost && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={`absolute bottom-10 ${lost < 0 ? "left-2" : "right-2"} rounded-full bg-card text-xs dark:bg-card`}
            aria-label="Back to the marker"
            onClick={() => player && wave.current?.placed(player.now(), player.playing)}
          >
            {lost < 0 && <ArrowLeft />}
            Marker
            {lost > 0 && <ArrowRight />}
          </Button>
        )}
        {!ready && (
          <p className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader className="size-4 animate-spin" /> Reading the {what}
          </p>
        )}
        {ready && coming && (
          <p
            role="status"
            className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground"
          >
            <Loader className="size-4 animate-spin" /> Getting the waveform
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center">
        <Button
          type="button"
          className="mr-3 size-11 rounded-full"
          aria-label={playing ? "Pause" : "Play"}
          disabled={!player}
          onClick={toggle}
        >
          {playing ? <Pause /> : <Play />}
        </Button>
        <span className="text-sm leading-tight whitespace-nowrap text-muted-foreground tabular-nums">
          <span ref={time} />
          {/* Below it on a phone, so all buttons fit beside it. */}
          {player && <span className="max-sm:block"> / {clock(player.seconds, 0.01)}</span>}
        </span>
        <span className="ml-auto flex">
          {/* It has its place from the start, so that nothing moves away from under a finger when notes are found. */}
          {!flat && (
            <Button
              type="button"
              variant="ghost"
              className={`${tool} ${musical ? "" : "invisible"} ${like.notes ? "" : "opacity-40"}`}
              aria-label="Show notes"
              aria-pressed={like.notes}
              onClick={() => prefer({ notes: !like.notes })}
            >
              <Music />
            </Button>
          )}
          {!flat && (
            <Button
              type="button"
              variant="ghost"
              className={tool}
              aria-label={`Look of the waveform: ${LOOK[like.look][1]}`}
              onClick={another}
            >
              {LOOK[like.look][0]}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            className={tool}
            aria-label="Zoom out"
            onClick={() => wave.current?.closer(0.5)}
          >
            <ZoomOut />
          </Button>
          <Button
            type="button"
            variant="ghost"
            className={tool}
            aria-label="Zoom in"
            onClick={() => wave.current?.closer(2)}
          >
            <ZoomIn />
          </Button>
          <Button
            type="button"
            variant="ghost"
            className={tool}
            aria-label="Show all"
            onClick={() => player && wave.current?.go(0, player.seconds)}
          >
            <Maximize />
          </Button>
        </span>
      </div>
      {editing && (
        <Button type="button" variant="outline" className="h-11 w-full" disabled={!player} onClick={mark}>
          {live
            ? `${clock(live.from)} to ${clock(live.to)}`
            : begun === null
              ? "Mark from here"
              : `Mark from ${clock(begun, 0.01)} to here`}
        </Button>
      )}
      {pending && (
        <div role="status" className="flex items-center gap-2 text-sm">
          <p className="flex-1">
            The region belongs to a part that begins at {clock(begun ?? 0, 0.01)}. Go to its end and tap the button
            {flat ? "" : ", or draw the part on the waveform"}.
          </p>
          <Button type="button" variant="ghost" className="h-11" onClick={discard}>
            Discard
          </Button>
        </div>
      )}
      {editing?.regions && !editing.value.length && !pending && (
        <p className="text-sm text-muted-foreground">
          You can also draw on the video to select a region of it. Without one, a part is about the whole picture.
        </p>
      )}
      {editing && !editing.value.length && !flat && (
        <p className="text-sm text-muted-foreground">
          Draw on the waveform to mark a part. Or play it, and tap “Mark from here” at the start and at the end.
        </p>
      )}
      {flat && (
        <p className="text-sm text-muted-foreground">
          {video
            ? "It has no sound that can be shown here, or is too large for that."
            : "It is too long to show its waveform on this device."}
        </p>
      )}
    </div>
  );
}
