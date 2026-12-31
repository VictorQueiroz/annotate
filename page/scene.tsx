import { useEffectEvent } from "react";
import { required } from "../src/required.ts";
import { useState, useLayoutEffect, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Fields } from "./fields";
import { rigKinds, type RigTarget, type Field, type Section } from "../src/jobs";
import type { Loaded } from "./media";
import { Toolbar, Bones, distance } from "./scene-controls";
import { geometry, type Marker, type RigNode, type Resources, type View } from "./geometry";
import { surface, type Surface } from "./surface";
const home: View = { object: "", clip: -1, yaw: 0.45, pitch: 0.24, zoom: 1 };
export interface Marks {
  field: Field;
  value: Section[];
  onChange: (value: Section[]) => void;
  job: string;
}
type Model = Awaited<ReturnType<typeof geometry>>;
export default function Scene({
  file,
  name,
  resources,
  marks,
  problem,
  label,
}: {
  file: Loaded;
  name: string;
  resources: Resources;
  marks?: Marks;
  problem: (message: string | null) => void;
  label: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    drag = useRef<{ x: number; y: number; view: View } | null>(null);
  const [ready, setReady] = useState<{ model: Model; device: Surface }>(),
    [error, fail] = useState(""),
    [view, set] = useState(home),
    [trail, trace] = useState(""),
    [markers, show] = useState<Marker[]>([]),
    [time, seek] = useState(0),
    [start, begin] = useState<number>(),
    [playing, play] = useState(false),
    [replay, limit] = useState<Section>();
  const model = ready?.model,
    clip = model?.clips[view.clip],
    duration = clip?.duration ?? 0;
  useEffect(() => {
    let gone = false,
      device: Surface | undefined;
    async function open() {
      const model = await geometry(name, file, resources);
      if (gone) return;
      device = await surface(required(canvas.current), fail);
      if (gone) return device?.close();
      setReady({ model, device });
    }
    open().catch((e) => !gone && fail(String(e)));
    return () => {
      gone = true;
      device?.close();
    };
  }, [file, name, resources]);
  function selectNode(n: RigNode, kind: RigTarget["kind"] = view.rig?.kind ?? "joint") {
    if ((kind === "bone" && n.parent < 0) || (kind === "weights" && !n.joint)) kind = "joint";
    set({ ...view, object: "", rig: { node: n.node, parent: n.parent, name: n.name, kind } });
  }
  const node = view.rig && model?.rig.get(view.rig.node);
  const marker = markers.find((m) => m.node === node?.node);
  const valid = (s: Section) =>
    !!model &&
    !!s.target &&
    (!s.target.rig ||
      (model.rig.get(s.target.rig.node)?.parent === s.target.rig.parent &&
        model.rig.get(s.target.rig.node)?.name === s.target.rig.name &&
        (s.target.rig.kind !== "weights" || model.rig.get(s.target.rig.node)?.joint === true))) &&
    (!s.target.object || model.objects.includes(s.target.object)) &&
    s.to <= (s.target.clip === -1 ? 0 : (model.clips[s.target.clip]?.duration ?? -1)) + 0.000001;
  const message =
    error ||
    (!model
      ? "Opening scene"
      : marks?.value.some((s) => !valid(s))
        ? "Remove marks outside this scene"
        : start !== undefined
          ? "Finish the motion or cancel"
          : null);
  const report = useEffectEvent(problem);
  useEffect(() => report(message), [message]);
  const [side, resize] = useState(1);
  useLayoutEffect(() => {
    const el = required(canvas.current);
    const measure = () =>
      resize(Math.max(1, Math.min(4096, Math.round(el.getBoundingClientRect().width * window.devicePixelRatio))));
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  useLayoutEffect(() => {
    if (!ready) return;
    try {
      ready.device.draw(ready.model.frame(view, time));
      if (view.rig) {
        show(ready.model.markers(view));
        const saved = replay?.target?.rig === view.rig ? replay : undefined;
        trace(ready.model.trail(view, saved?.from ?? 0, saved?.to ?? duration));
      }
    } catch (e) {
      fail(String(e));
    }
  }, [ready, view, time, side, replay, duration]);
  const playbackTime = useEffectEvent(() => time);
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const end = replay?.to ?? duration,
      since = performance.now() - playbackTime() * 1000;
    function tick(now: number) {
      const t = Math.max(0, Math.min((now - since) / 1000, end));
      seek(t);
      if (t >= end) play(false);
      else id = requestAnimationFrame(tick);
    }
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, duration, replay]);
  function mark(from: number) {
    play(false);
    begin(undefined);
    // Match the stored section timestamps, including at STEP discontinuities.
    const a = +Math.min(from, time).toFixed(6),
      b = +Math.max(from, time).toFixed(6);
    try {
      const target = required(model).capture(view, a, b);
      marks?.onChange([...marks.value, { from: a, to: b, target, values: {}, written: {} }]);
    } catch (e) {
      fail(String(e));
    }
  }
  if (error) return <p role="alert">{error}</p>;
  return (
    <div className="space-y-3">
      <p className="font-medium">{label}</p>
      <div className="relative mx-auto aspect-square w-full max-w-[28rem] overflow-hidden rounded-xl">
        <canvas
          ref={canvas}
          width={side}
          height={side}
          data-renderer={ready?.device.name}
          aria-label={label}
          className="mx-auto aspect-square w-full max-w-[28rem] touch-none rounded-xl bg-secondary"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY, view };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            set({
              ...d.view,
              yaw: (d.view.yaw + (e.clientX - d.x) * 0.01) % (2 * Math.PI),
              pitch: Math.max(-Math.PI / 2, Math.min(Math.PI / 2, d.view.pitch + (e.clientY - d.y) * 0.01)),
            });
          }}
          onPointerCancel={() => (drag.current = null)}
          onPointerUp={(e) => {
            const d = drag.current;
            drag.current = null;
            if (!model || !d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
            const r = e.currentTarget.getBoundingClientRect();
            if (view.rig) {
              const x = (e.clientX - r.left) / r.width,
                y = (e.clientY - r.top) / r.height;
              let nearest: Marker | undefined,
                best = 22 / r.width;
              for (const m of markers) {
                const d = Math.hypot(x - m.x, y - m.y);
                if (d < best || (d === best && m.depth < (nearest?.depth ?? 1))) {
                  nearest = m;
                  best = d;
                }
              }
              if (nearest) selectNode(nearest);
              return;
            }
            set({
              ...view,
              object: model.pick((2 * (e.clientX - r.left)) / r.width - 1, 1 - (2 * (e.clientY - r.top)) / r.height),
            });
          }}
        />
        {node && <Bones trail={trail} markers={markers} selected={node.node} />}
      </div>
      {!model ? (
        <p>Opening scene…</p>
      ) : (
        <>
          <Toolbar
            actions={
              node
                ? [
                    {
                      label: "Previous",
                      run: () => selectNode(model.nodes[(node.index - 1 + model.nodes.length) % model.nodes.length]),
                    },
                    { label: "Next", run: () => selectNode(model.nodes[(node.index + 1) % model.nodes.length]) },
                    ...(clip
                      ? [
                          {
                            label: "Trace",
                            active: view.rig?.kind === "trajectory",
                            run: () => selectNode(node, "trajectory"),
                          },
                        ]
                      : []),
                    { label: "Mesh", active: true, run: () => set({ ...view, rig: undefined }) },
                  ]
                : [
                    { label: "Front", run: () => set({ ...view, yaw: 0, pitch: 0 }) },
                    { label: "Side", run: () => set({ ...view, yaw: Math.PI / 2, pitch: 0 }) },
                    { label: "Reset", run: () => set({ ...home, clip: view.clip }) },
                    ...(model.rig.size
                      ? [
                          {
                            label: "Rig",
                            run: () => {
                              selectNode(model.nodes.find((n) => n.joint) ?? model.nodes[0]);
                            },
                          },
                        ]
                      : []),
                  ]
            }
          />
          <div className="flex items-center gap-3 text-sm">
            <span>Drag to orbit · Tap {node ? "a joint" : "to select"}</span>
            <input
              className="min-w-0 flex-1"
              type="range"
              aria-label="Zoom"
              min=".1"
              max="8"
              step=".05"
              value={view.zoom}
              onChange={(e) => set({ ...view, zoom: +e.target.value })}
            />
          </div>
          {node ? (
            <div className="bg-secondary space-y-2 rounded-xl p-3">
              <div className="grid grid-cols-2 gap-2">
                <label className="text-sm">
                  Rig node
                  <select
                    aria-label="Rig node"
                    className="bg-background mt-1 w-full rounded-lg p-2"
                    value={node.node}
                    onChange={(e) => selectNode(required(model.rig.get(+e.target.value)))}
                  >
                    {model.nodes.map((n) => (
                      <option key={n.node} value={n.node}>
                        {n.node} · {n.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm">
                  Annotation
                  <select
                    aria-label="Rig annotation"
                    className="bg-background mt-1 w-full rounded-lg p-2"
                    value={required(view.rig).kind}
                    onChange={(e) => selectNode(node, e.target.value as RigTarget["kind"])}
                  >
                    {rigKinds.map((k) => (
                      <option
                        key={k}
                        value={k}
                        disabled={(k === "bone" && node.parent < 0) || (k === "weights" && !node.joint)}
                      >
                        {k}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="text-xs">
                {node.joint ? "Skin joint" : "Transform"} · {model.rig.get(node.parent)?.name ?? "Root"} → {node.name}
              </div>
              {marker && (
                <div className="font-mono text-xs">XYZ · {marker.world.map((v) => v.toFixed(3)).join(" / ")} m</div>
              )}
              {view.rig?.kind === "weights" && (
                <div className="text-xs">Joint influence · dark blue to amber, modulated by material.</div>
              )}
            </div>
          ) : (
            <select
              aria-label="Object"
              className="w-full rounded-lg border p-2"
              value={view.object}
              onChange={(e) => set({ ...view, object: e.target.value })}
            >
              <option value="">Whole scene</option>
              {model.objects.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          )}
          {!!model.clips.length && (
            <select
              aria-label="Motion"
              className="w-full rounded-lg border p-2"
              value={view.clip}
              onChange={(e) => {
                play(false);
                seek(0);
                limit(undefined);
                begin(undefined);
                set({ ...view, clip: +e.target.value });
              }}
            >
              <option value="-1">Static pose</option>
              {model.clips.map((c, i) => (
                <option key={i} value={i}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
          {clip && (
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  // Pausing inside a mark keeps its path and end time. Once
                  // playback has finished, Play returns to the full clip.
                  if (!playing && replay && time >= replay.to) limit(undefined);
                  if (!playing && time >= duration) seek(0);
                  play(!playing);
                }}
              >
                {playing ? "Pause" : "Play"}
              </Button>
              <input
                aria-label="Position"
                className="min-w-0 flex-1"
                type="range"
                min={0}
                max={duration}
                step="any"
                value={time}
                onChange={(e) => {
                  play(false);
                  limit(undefined);
                  seek(+e.target.value);
                }}
              />
              {time.toFixed(2)} s
            </div>
          )}
          {marks && (
            <div className="flex flex-wrap gap-2">
              {start === undefined ? (
                <>
                  <Button onClick={() => mark(time)}>
                    {view.rig
                      ? "Mark " + view.rig.kind
                      : clip
                        ? "Mark pose"
                        : view.object
                          ? "Mark object"
                          : "Mark scene"}
                  </Button>
                  {clip && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        limit(undefined);
                        begin(time);
                      }}
                    >
                      Start motion
                    </Button>
                  )}
                </>
              ) : (
                <>
                  <Button disabled={time === start} onClick={() => mark(start)}>
                    End motion ({start.toFixed(2)} s)
                  </Button>
                  <Button variant="outline" onClick={() => begin(undefined)}>
                    Cancel
                  </Button>
                </>
              )}
            </div>
          )}
          {marks?.value.map((s, i) => (
            <div className="space-y-3 rounded-lg border p-3" key={i}>
              <div className="flex items-center gap-2">
                <button
                  className="flex-1 text-left text-sm"
                  disabled={!valid(s)}
                  onClick={() => {
                    set(required(s.target));
                    seek(s.from);
                    limit(s);
                    play(s.to > s.from);
                    begin(undefined);
                  }}
                >
                  {valid(s)
                    ? required(s.target).rig
                      ? required(s.target?.rig).name + " · " + required(s.target?.rig).kind
                      : required(s.target).object || "Whole scene"
                    : "Unavailable target"}
                  {s.target &&
                    s.target.rig &&
                    s.to > s.from &&
                    " · " +
                      distance(s.target.rig).toFixed(3) +
                      " m · " +
                      (distance(s.target.rig) / (s.to - s.from)).toFixed(3) +
                      " m/s avg"}
                  {s.target &&
                    s.target.clip >= 0 &&
                    " · " + model.clips[s.target.clip]?.name + " · " + s.from.toFixed(2) + "–" + s.to.toFixed(2) + " s"}
                </button>
                <Button variant="outline" onClick={() => marks.onChange(marks.value.filter((_, j) => i !== j))}>
                  Remove
                </Button>
              </div>
              <Fields
                fields={marks.field.fields ?? []}
                around={{ job: marks.job, task: { id: "" } }}
                said={s}
                onChange={({ said }) => marks.onChange(marks.value.with(i, { ...s, ...said }))}
              />
            </div>
          ))}
        </>
      )}
    </div>
  );
}
