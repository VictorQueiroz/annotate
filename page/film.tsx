import { required } from "../src/required.ts";
// A video, and the regions of its picture that belong to what is on the screen.
import { cn } from "cn";
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { Region } from "../src/jobs";
import { touch } from "./gestures";

export interface Box {
  /** The index of its section, or -1 while it has none. */
  n: number;
  region: Region;
  chosen: boolean;
}
const CORNERS = ["nw", "ne", "sw", "se"] as const;
type Corner = (typeof CORNERS)[number];
/** Pixels. A hand that moved less has tapped, and a smaller region was not meant. */
const LEAST = 6;

function transform(e: import("./instance").Engine, mode: number, r: Region, dx: number, dy: number): Region {
  const ptr = e.region(mode, r.x, r.y, r.width, r.height, dx, dy);
  const [x, y, width, height] = new Float64Array(e.memory.buffer, ptr, 4);
  return { x, y, width, height };
}
export function Film(props: {
  editor: RefObject<import("./instance").Engine | null>;
  video: RefObject<HTMLVideoElement | null>;
  url: string;
  /** Whether it will be downloaded as a whole. Then the browser need not get much of it as well. */
  coming: boolean;
  boxes: Box[];
  /** Whether regions can be drawn and changed. */
  edit: boolean;
  /** A hand begins to draw or to move something. */
  onStart: () => void;
  onTap: () => void;
  onDraw: (region: Region) => void;
  onChoose: (n: number) => void;
  onChange: (n: number, region: Region) => void;
  onRemove: (n: number) => void;
}) {
  const { video, boxes, edit } = props;
  const picture = useRef<HTMLDivElement>(null),
    latest = useRef(props);
  latest.current = props;
  const [shape, setShape] = useState(16 / 9),
    /** What a hand is drawing or moving. `n` is null for a new one. */
    [live, setLive] = useState<{ n: number | null; region: Region } | null>(null);

  useEffect(() => {
    let from: { x: number; y: number; box?: Box; corner?: Corner; moved: boolean } | undefined,
      now: typeof live = null;
    const show = (next: typeof live) => setLive((now = next));
    const size = () => [required(picture.current).clientWidth, required(picture.current).clientHeight] as const;
    return touch(required(picture.current), {
      down(x, y, on) {
        const grab = latest.current.edit ? on.closest<HTMLElement>("[data-grab]")?.dataset.grab : undefined,
          box = grab === undefined ? undefined : latest.current.boxes.find((b) => b.chosen);
        from = { x, y, box, corner: CORNERS.find((c) => c === grab), moved: false };
      },
      move(x, y) {
        if (!from) return;
        if (!from.moved) {
          if (Math.hypot(x - from.x, y - from.y) < LEAST) return;
          from.moved = true;
          if (latest.current.edit) latest.current.onStart();
        }
        if (!latest.current.edit) return;
        const [w, h] = size(),
          [dx, dy] = [(x - from.x) / w, (y - from.y) / h],
          { box, corner } = from;
        const e = required(latest.current.editor.current);
        if (!box)
          return show({
            n: null,
            region: transform(e, 0, { x: from.x / w, y: from.y / h, width: 0, height: 0 }, x / w, y / h),
          });
        const r = box.region;
        if (!corner) return show({ n: box.n, region: transform(e, 1, r, dx, dy) });
        show({ n: box.n, region: transform(e, 3 + CORNERS.indexOf(corner), r, dx, dy) });
      },
      up(cancelled) {
        const was = from,
          done = now,
          [w, h] = size();
        from = undefined;
        show(null);
        if (cancelled || !was) return;
        const { boxes, edit, onTap, onChoose, onDraw, onChange } = latest.current;
        if (!was.moved) {
          // The smallest one under the hand, and with each more tap the next larger one.
          const holds = ({ x, y, width, height }: Region) =>
            required(latest.current.editor.current).hit(x, y, width, height, was.x / w, was.y / h);
          const under = boxes
            .filter((b) => edit && holds(b.region))
            .sort((a, b) => a.region.width * a.region.height - b.region.width * b.region.height);
          if (under.length) onChoose(under[(under.findIndex((b) => b.chosen) + 1) % under.length].n);
          else if (!was.box) onTap();
          return;
        }
        if (!done || done.region.width * w < LEAST || done.region.height * h < LEAST) return;
        if (done.n === null) onDraw(done.region);
        else onChange(done.n, done.region);
      },
    });
  }, []);

  /** Arrows move the region, and change its size with Shift. */
  function key(e: KeyboardEvent, { n, region: r }: Box) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      return props.onRemove(n);
    }
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!by) return;
    e.preventDefault();
    const [dx, dy] = by.map((v) => v / 100) as [number, number];
    props.onChange(n, transform(required(props.editor.current), e.shiftKey ? 2 : 1, r, dx, dy));
  }

  const shown = boxes.map((b) => (live && live.n === b.n ? { ...b, region: live.region } : b));
  const place = (r: Region) => ({
    left: `${r.x * 100}%`,
    top: `${r.y * 100}%`,
    width: `${r.width * 100}%`,
    height: `${r.height * 100}%`,
  });
  const tiny = (r: Region) => {
    const { clientWidth: w = 0, clientHeight: h = 0 } = picture.current ?? {};
    return r.width * w < 40 || r.height * h < 32;
  };
  const frame = "absolute rounded-sm border-2 shadow-[0_0_0_1px_rgb(0_0_0/0.6),inset_0_0_0_1px_rgb(0_0_0/0.6)]";
  return (
    <div
      ref={picture}
      className={cn(
        "relative mx-auto touch-pan-y overflow-hidden rounded-lg bg-black select-none [-webkit-touch-callout:none]",
        edit ? "cursor-crosshair" : "cursor-pointer",
      )}
      // As large as the picture, so that a part of it is the same part of the video.
      style={{ aspectRatio: shape, width: `min(100%, ${60 * shape}vh)` }}
    >
      <video
        ref={video}
        src={props.url}
        playsInline
        preload={props.coming ? "metadata" : "auto"}
        aria-label="The picture"
        className="pointer-events-none absolute inset-0 size-full"
        onLoadedMetadata={({ currentTarget: v }) => v.videoWidth && setShape(v.videoWidth / v.videoHeight)}
      />
      {shown.map((b) => (
        <div
          key={b.n}
          role="button"
          tabIndex={0}
          aria-pressed={b.chosen}
          aria-label={b.n < 0 ? "Region of the new section" : `Region of section ${b.n + 1}`}
          data-grab={b.chosen && edit ? "all" : undefined}
          className={cn(
            frame,
            "outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
            b.chosen ? "border-white" : "border-white/60",
            b.chosen && edit && "z-10 cursor-move touch-none",
          )}
          style={place(b.region)}
          onFocus={(e) => !b.chosen && e.currentTarget.matches(":focus-visible") && props.onChoose(b.n)}
          onKeyDown={(e) => edit && key(e, b)}
        >
          {b.n >= 0 && (
            <span
              className={cn(
                "pointer-events-none absolute bg-black/70 px-1 text-xs text-white tabular-nums",
                // Its corner follows the inner edge of the frame. Beside a region that it would cover.
                !tiny(b.region) ? "top-0 left-0 rounded-tl-[4px] rounded-br-sm" : "top-0 rounded-sm",
                tiny(b.region) && (b.region.x > 0.5 ? "right-full mr-2" : "left-full ml-2"),
              )}
            >
              {b.n + 1}
            </span>
          )}
          {b.chosen &&
            edit &&
            CORNERS.map((c) => (
              <span
                key={c}
                data-grab={c}
                className={cn(
                  "absolute flex size-6 touch-none items-center justify-center pointer-coarse:size-10",
                  "after:size-3 after:rounded-full after:border after:border-black/60 after:bg-white",
                  c.startsWith("n") ? "top-0 -translate-y-1/2" : "bottom-0 translate-y-1/2",
                  c.endsWith("w") ? "left-0 -translate-x-1/2" : "right-0 translate-x-1/2",
                  c === "nw" || c === "se" ? "cursor-nwse-resize" : "cursor-nesw-resize",
                )}
              />
            ))}
        </div>
      ))}
      {live?.n === null && <div className={cn(frame, "border-white")} style={place(live.region)} />}
    </div>
  );
}
