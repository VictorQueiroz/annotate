// What hands do on a waveform. Browsers and the Mac app's web view report the same gesture in different ways. Here they
// become the same few calls, so everything after this is the same everywhere. The tests in test/recording/ prove it.
import type { Wave } from "./engine";

/** Safari, and with it the Mac app, reports a pinch on a trackpad like this. Other browsers send a wheel with Ctrl. */
interface Pinch extends UIEvent {
  scale: number;
  clientX: number;
}
/** Milliseconds. A finger that rests for longer does not want to scroll the page. */
const HOLD = 250;

/** Hands everything that happens on `canvas` to the waveform, if there is one by then. Returns what ends it. */
export function listen(canvas: HTMLCanvasElement, wave: () => Wave | null): () => void {
  const over = new AbortController(),
    down = new Set<number>();
  const on = <E extends Event>(name: string, work: (e: E, w: Wave) => void) =>
    canvas.addEventListener(
      name,
      (e) => {
        const w = wave();
        if (w) work(e as E, w);
      },
      { signal: over.signal, passive: false }, // or it could not stop the page from moving
    );

  // Browsers number fingers as they like, also below zero. The waveform gets small numbers.
  const ids: (number | undefined)[] = [];
  const number = (id: number) => {
    const at = ids.indexOf(id);
    if (at >= 0) return at;
    const free = ids.indexOf(undefined),
      n = free < 0 ? ids.length : free;
    ids[n] = id;
    return n;
  };
  const drop = (id: number, w: Wave, cancelled: boolean) => {
    const n = ids.indexOf(id);
    if (n < 0) return;
    ids[n] = undefined;
    down.delete(id);
    w.up(n, cancelled);
  };

  // Fingers come as touches. Only these let the page decide late, and for each finger, whether it scrolls: the rule in
  // CSS lets a finger that holds an edge scroll the page as soon as it goes up or down.
  const touches = "ontouchstart" in window,
    other = (e: PointerEvent) => !touches || e.pointerType !== "touch";
  on<PointerEvent>("pointerdown", (e, w) => {
    if (e.button || !other(e)) return;
    canvas.setPointerCapture(e.pointerId);
    down.add(e.pointerId);
    w.down(number(e.pointerId), e.offsetX, e.offsetY, e.pointerType === "touch");
  });
  on<PointerEvent>("pointermove", (e, w) => {
    if (!other(e)) return;
    if (down.has(e.pointerId)) w.move(number(e.pointerId), e.offsetX, e.offsetY);
    if (!e.buttons) canvas.style.cursor = w.onEdge(e.offsetX, e.offsetY) ? "ew-resize" : "";
  });
  for (const name of ["pointerup", "pointercancel"])
    on<PointerEvent>(name, (e, w) => other(e) && drop(e.pointerId, w, name === "pointercancel"));

  /** Whose the fingers are. Until it is known, the page may still scroll. */
  let whose: "nobody" | "wave" | "page" = "nobody",
    began = { x: 0, y: 0, time: 0 };
  const place = (t: Touch) => {
    const { left, top } = canvas.getBoundingClientRect();
    return [t.clientX - left, t.clientY - top] as const;
  };
  on<TouchEvent>("touchstart", (e, w) => {
    const first = !down.size;
    if (first) {
      whose = "nobody";
      const t = e.changedTouches[0]!;
      began = { x: t.clientX, y: t.clientY, time: e.timeStamp };
    }
    if (whose === "page") return;
    // An edge and the part below are there to be moved, and two fingers zoom. None of it can mean the page.
    if (e.targetTouches.length > 1 || (first && w.grabs(...place(e.changedTouches[0]!)))) whose = "wave";
    if (whose === "wave" && e.cancelable) e.preventDefault();
    for (const t of e.changedTouches) {
      down.add(t.identifier);
      w.down(number(t.identifier), ...place(t), true);
    }
  });
  on<TouchEvent>("touchmove", (e, w) => {
    if (whose === "nobody") {
      const t = e.changedTouches[0]!,
        x = Math.abs(t.clientX - began.x),
        y = Math.abs(t.clientY - began.y);
      // Sideways, or after it was held for a moment, it means the waveform. Up or down, it means the page.
      if (e.cancelable && (x > y || e.timeStamp - began.time > HOLD)) whose = "wave";
      else if (!e.cancelable || y > 6) {
        whose = "page";
        for (const id of [...down]) drop(id, w, true);
      }
    }
    if (whose !== "wave") return;
    if (e.cancelable) e.preventDefault();
    for (const t of e.changedTouches) if (down.has(t.identifier)) w.move(number(t.identifier), ...place(t));
  });
  for (const name of ["touchend", "touchcancel"])
    on<TouchEvent>(name, (e, w) => {
      for (const t of e.changedTouches) drop(t.identifier, w, name === "touchcancel");
    });

  on<WheelEvent>("wheel", (e, w) => {
    const lines = e.deltaMode ? 16 : 1;
    if (e.ctrlKey || e.metaKey) w.zoom(Math.exp(-e.deltaY * lines * 0.01), e.offsetX);
    else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) w.pan((e.deltaX || e.deltaY) * lines);
    else return; // the page scrolls
    e.preventDefault();
  });
  let scale = 1;
  on<Pinch>("gesturestart", (e) => {
    e.preventDefault();
    scale = 1;
  });
  on<Pinch>("gesturechange", (e, w) => {
    e.preventDefault();
    // Fingers on a touch screen have already come as pointers.
    if (!down.size) w.zoom(e.scale / scale, e.clientX - canvas.getBoundingClientRect().left);
    scale = e.scale;
  });
  return () => over.abort();
}

/** What a hand does on a picture, in pixels from its top left corner. */
export interface Hand {
  down(x: number, y: number, on: Element): void;
  move(x: number, y: number): void;
  up(cancelled: boolean): void;
}
/**
 * The same for a picture that a person draws on. A finger that starts up or down scrolls the page, unless it rests for a
 * moment first or is on something with `data-grab`, which is there to be moved.
 */
export function touch(picture: HTMLElement, hand: Hand): () => void {
  const over = new AbortController(),
    fingers = "ontouchstart" in window;
  const on = <E extends Event>(name: string, work: (e: E) => void) =>
    picture.addEventListener(name, (e) => work(e as E), { signal: over.signal, passive: false });
  const at = (e: { clientX: number; clientY: number }) => {
    const { left, top } = picture.getBoundingClientRect();
    return [e.clientX - left, e.clientY - top] as const;
  };
  /** The one pointer or finger that counts. */
  let id: number | undefined;
  const end = (cancelled: boolean) => {
    id = undefined;
    hand.up(cancelled);
  };
  const other = (e: PointerEvent) => !fingers || e.pointerType !== "touch";
  on<PointerEvent>("pointerdown", (e) => {
    if (e.button || id !== undefined || !other(e)) return;
    id = e.pointerId;
    picture.setPointerCapture(id);
    hand.down(...at(e), e.target as Element);
  });
  on<PointerEvent>("pointermove", (e) => other(e) && e.pointerId === id && hand.move(...at(e)));
  for (const name of ["pointerup", "pointercancel"])
    on<PointerEvent>(name, (e) => other(e) && e.pointerId === id && end(name === "pointercancel"));

  let mine = false,
    began = { x: 0, y: 0, time: 0 };
  const same = (e: TouchEvent) => [...e.changedTouches].find((t) => t.identifier === id);
  on<TouchEvent>("touchstart", (e) => {
    if (id !== undefined) return;
    const t = e.changedTouches[0]!,
      target = t.target as Element;
    id = t.identifier;
    mine = !!target.closest("[data-grab]");
    began = { x: t.clientX, y: t.clientY, time: e.timeStamp };
    if (mine && e.cancelable) e.preventDefault();
    hand.down(...at(t), target);
  });
  on<TouchEvent>("touchmove", (e) => {
    const t = same(e);
    if (!t) return;
    if (!mine) {
      const x = Math.abs(t.clientX - began.x),
        y = Math.abs(t.clientY - began.y);
      if (e.cancelable && (x > y || e.timeStamp - began.time > HOLD)) mine = true;
      else if (!e.cancelable || y > 6) return end(true);
      else return;
    }
    if (e.cancelable) e.preventDefault();
    hand.move(...at(t));
  });
  for (const name of ["touchend", "touchcancel"])
    on<TouchEvent>(name, (e) => {
      if (same(e)) end(name === "touchcancel");
    });
  return () => over.abort();
}
