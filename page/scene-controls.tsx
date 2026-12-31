import { required } from "../src/required.ts";
import { useEffect, useRef, useState } from "react";
import { createUI, Button, Text, View, type UIRoot } from "ludic-canvas";
import type { Marker } from "./geometry";
import type { RigTarget } from "../src/jobs";

export interface Action {
  label: string;
  run: () => void;
  active?: boolean;
}
// Ludic owns hit testing, keyboard focus and the accessible DOM mirror.
// Keep native controls available if the second graphics context is refused.
export function Toolbar({ actions }: { actions: Action[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [root, setRoot] = useState<UIRoot>(),
    [failed, fail] = useState(false);
  useEffect(() => {
    if (failed) return;
    const controller = new AbortController();
    const fallback = () => {
      if (!controller.signal.aborted) fail(true);
    };
    createUI({
      canvas: required(canvas.current),
      renderer: "auto",
      textSelection: false,
      signal: controller.signal,
      onError: fallback,
    }).then((ui) => {
      if (!controller.signal.aborted) setRoot(ui);
    }, fallback);
    return () => controller.abort();
  }, [failed]);
  useEffect(() => {
    if (!root || failed) return;
    root.render(
      <View style={{ flexDirection: "row", width: "100%", height: "100%", gap: 5 }}>
        {actions.map(({ label, run, active }) => (
          <Button
            key={label}
            label={label}
            onPress={run}
            style={{
              flexGrow: 1,
              flexBasis: 0,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 9,
              background: active ? "#08786e" : "#263449",
            }}
            hoverStyle={{ background: "#365575" }}
            pressStyle={{ background: "#11685e" }}
          >
            <Text style={{ fontSize: 17, color: "#ffffff" }}>{label}</Text>
          </Button>
        ))}
      </View>,
    );
  }, [root, actions, failed]);
  if (failed)
    return (
      <div className="flex gap-1">
        {actions.map((a) => (
          <button type="button" key={a.label} className="bg-secondary min-h-11 flex-1 rounded-md" onClick={a.run}>
            {a.label}
          </button>
        ))}
      </div>
    );
  return (
    <div className="relative h-11">
      <canvas
        aria-label="Scene controls"
        ref={canvas}
        data-ludic={root ? "ready" : "loading"}
        className="block size-full touch-none"
      />
    </div>
  );
}

export function Bones({ markers, selected, trail }: { markers: Marker[]; selected: number; trail: string }) {
  const nodes = new Map(markers.map((m) => [m.node, m]));
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full" viewBox="0 0 448 448">
      {trail && <polyline points={trail} fill="none" stroke="#ffd575" strokeDasharray="4 4" strokeWidth={3} />}
      {markers.map((m) => {
        const parent = nodes.get(m.parent);
        return (
          parent && (
            <line
              key={m.node}
              x1={parent.x * 448}
              y1={parent.y * 448}
              x2={m.x * 448}
              y2={m.y * 448}
              stroke={selected === m.node ? "#ffd575" : "#78e3ee"}
              strokeWidth={selected === m.node ? 4 : 2}
            />
          )
        );
      })}
      {markers.map((m) => (
        <circle
          key={m.node}
          cx={m.x * 448}
          cy={m.y * 448}
          r={selected === m.node ? 9 : 5}
          stroke="#142032"
          strokeWidth={2}
          fill={m.node === selected ? "#ffd575" : m.joint ? "#78e3ee" : "#ffffff"}
        />
      ))}
    </svg>
  );
}

export function distance(rig: RigTarget) {
  return rig.samples
    .slice(1)
    .reduce((sum, m, i) => sum + Math.hypot(...m.slice(9).map((v, j) => v - rig.samples[i][j + 9])), 0);
}
