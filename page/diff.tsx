import { useEffectEvent } from "react";
import { required } from "../src/required.ts";
// Reusable read-only surface. The host owns annotations and their editing UI.
import { useEffect, useRef, useState } from "react";
import address from "./diff.wasm?url";

interface Diff {
  memory: WebAssembly.Memory;
  _initialize(): void;
  reserve(bytes: number, font: boolean): number;
  open(): number;
  columns(): number;
  row(index: number, left: number, width: number, mark: number): number;
}
type Range = { from: number; to: number };
export const lines = ({ from, to }: Range) => (to === from + 1 ? `Line ${to}` : `Lines ${from + 1}–${to}`);
interface Props {
  file: Blob;
  label: string;
  marks?: readonly Range[];
  selected?: number;
  request?: number;
  onSelect?: (from: number, to: number) => void;
  onCount?: (count: number) => void;
}

async function bytes(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw Error("Patch viewer assets unavailable");
  return r.arrayBuffer();
}
async function open(file: Blob) {
  const [module, font, data] = await Promise.all([
    bytes(address).then(WebAssembly.compile),
    bytes("/Mono.ttf"),
    file.arrayBuffer(),
  ]);
  const e = (await WebAssembly.instantiate(module)).exports as WebAssembly.Exports & Diff;
  e._initialize();
  for (const source of [font, data]) {
    const ptr = e.reserve(source.byteLength, source === font);
    new Uint8Array(e.memory.buffer, ptr, source.byteLength).set(new Uint8Array(source));
  }
  const count = e.open();
  if (!count) throw Error("Empty patch or missing typeface");
  return { e, count };
}
const H = 24,
  limit = 8_000_000;
export function DiffViewer(props: Props) {
  const { file, label, marks, selected, request, onSelect, onCount } = props;
  const box = useRef<HTMLDivElement>(null),
    surface = useRef<HTMLCanvasElement>(null);
  const [doc, setDoc] = useState<Awaited<ReturnType<typeof open>>>(),
    [error, fail] = useState(false);
  const [anchor, start] = useState<number>(),
    [line, setLine] = useState("1");
  const view = useRef({ top: 0, scale: 1 });
  useEffect(() => {
    let gone = false;
    setDoc(undefined);
    fail(false);
    start(undefined);
    onCount?.(0);
    open(file)
      .then((d) => {
        if (!gone) {
          setDoc(d);
          onCount?.(d.count);
        }
      })
      .catch(() => {
        if (!gone) fail(true);
      });
    return () => {
      gone = true;
    };
  }, [file, onCount]);
  const count = doc?.count ?? 0;
  const height = Math.min(limit, count * H),
    width = Math.min(limit, 84 + (doc?.e.columns() ?? 0) * 8);
  useEffect(() => {
    if (!doc) return;
    const host = required(box.current),
      canvas = required(surface.current),
      ctx = required(canvas.getContext("2d", { alpha: false }));
    const { e } = doc;
    // Merge coverage once per edit, not per scroll or per visible row.
    const spans: Range[] = [];
    for (const r of [...(marks ?? [])].sort((a, b) => a.from - b.from)) {
      const prev = spans.at(-1);
      if (prev && r.from <= prev.to) prev.to = Math.max(prev.to, r.to);
      else spans.push({ ...r });
    }
    const chosen = marks?.[selected ?? -1];
    let frame = 0,
      lastLeft = -1;
    const cache = new Map<number, ImageData>();
    function paint() {
      frame = 0;
      const w = host.clientWidth,
        h = host.clientHeight;
      if (!w || !h) return;
      // Cap physical scroll extents below browser limits; map both endpoints exactly.
      const scale = height > h ? (count * H - h) / (height - h) : 1;
      const top = Math.max(0, Math.min(count * H - h, Math.round(host.scrollTop * scale)));
      view.current = { top, scale };
      const first = Math.floor(top / H),
        end = Math.min(count, Math.ceil((top + h) / H));
      const left = Math.max(
        0,
        Math.round((host.scrollLeft * (width > w ? (84 + e.columns() * 8 - w) / (width - w) : 1)) / 8),
      );
      if (canvas.width !== 2 * w || canvas.height !== 2 * h || lastLeft !== left) {
        canvas.style.width = w + "px";
        canvas.style.height = h + "px";
        canvas.width = 2 * w;
        canvas.height = 2 * h;
        cache.clear();
        lastLeft = left;
      }
      let lo = 0,
        hi = spans.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (spans[mid].to <= first) lo = mid + 1;
        else hi = mid;
      }
      for (const n of cache.keys()) if (n < first - 4 || n >= end + 4) cache.delete(n);
      for (let n = first; n < end; n++) {
        let image = cache.get(n);
        if (!image) {
          while (lo < spans.length && spans[lo].to <= n) lo++;
          const mark = anchor === n || (chosen && chosen.from <= n && n < chosen.to) ? 2 : spans[lo]?.from <= n ? 1 : 0;
          const ptr = e.row(n, left, 2 * w, mark);
          image = new ImageData(new Uint8ClampedArray(e.memory.buffer, ptr, 2 * w * 48 * 4).slice(), 2 * w, 48);
          cache.set(n, image);
        }
        ctx.putImageData(image, 0, 2 * (n * H - top));
      }
      canvas.dataset.first = String(first + 1);
      canvas.dataset.last = String(end);
    }
    function update() {
      if (!frame) frame = requestAnimationFrame(paint);
    }
    const resize = new ResizeObserver(update);
    resize.observe(host);
    host.addEventListener("scroll", update);
    paint();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      host.removeEventListener("scroll", update);
    };
  }, [doc, marks, selected, anchor, count, height, width]);
  function jump(n: number) {
    const host = box.current;
    if (host) host.scrollTop = Math.round(Math.max(0, n * H - host.clientHeight / 3) / view.current.scale);
  }
  const reveal = useEffectEvent(() => {
    const r = marks?.[selected ?? -1];
    if (r) jump(r.from);
  });
  useEffect(() => {
    reveal();
  }, [request, doc]);
  if (error) return <p role="alert">Cannot open this patch. Check the file and reload.</p>;
  if (!doc) return <p role="status">Indexing patch…</p>;
  const valid = Number.isInteger(+line) && +line >= 1 && +line <= count;
  function select(n: number) {
    if (!onSelect || n < 0 || n >= count) return;
    if (anchor === undefined) start(n);
    else {
      onSelect(Math.min(anchor, n), Math.max(anchor, n) + 1);
      start(undefined);
    }
  }
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <input
          className="w-24 rounded border p-2"
          type="number"
          min={1}
          max={count}
          aria-label="Patch line"
          value={line}
          onChange={(e) => setLine(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && valid) {
              e.preventDefault();
              jump(+line - 1);
            }
          }}
        />
        <span>of {count.toLocaleString()} lines</span>
        <button type="button" className="rounded border p-2" disabled={!valid} onClick={() => jump(+line - 1)}>
          Go
        </button>
        {onSelect && (
          <button type="button" className="rounded border p-2" disabled={!valid} onClick={() => select(+line - 1)}>
            {anchor === undefined ? "Start range" : "End range"}
          </button>
        )}
        {anchor !== undefined && (
          <button type="button" className="p-2" onClick={() => start(undefined)}>
            Cancel
          </button>
        )}
      </div>
      <div
        ref={box}
        tabIndex={0}
        role="region"
        aria-label={label + " patch"}
        className="h-[50vh] max-h-[560px] overflow-auto rounded-lg bg-[#191e26]"
      >
        <div style={{ height, width, minWidth: "100%" }}>
          <canvas
            ref={surface}
            className="sticky top-0 left-0 block"
            onClick={(ev) => {
              const n = Math.floor((view.current.top + ev.clientY - ev.currentTarget.getBoundingClientRect().top) / H);
              setLine(String(n + 1));
              select(n);
            }}
          />
        </div>
      </div>
      {onSelect && (
        <p aria-live="polite" className="text-sm text-muted-foreground">
          {anchor === undefined
            ? "Tap the first and last lines. Tap twice on one line to mark it."
            : `Starting at line ${anchor + 1}. Choose the last line.`}
        </p>
      )}
    </div>
  );
}
