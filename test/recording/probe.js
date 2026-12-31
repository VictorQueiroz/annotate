// Runs inside the page, in a browser and in the Mac app's web view. It only reads the page and says where things are.
// Hands are moved from outside, with the real events of each system.
const canvas = /** @type {HTMLCanvasElement & {seen?:Set<string>,watch?:MutationObserver}} */ (
    document.querySelector("canvas")
  ),
  button = (name) => document.querySelector(`button[aria-label=${JSON.stringify(name)}]`);
const seconds = (label) => {
  const text = /** @type {HTMLInputElement|null} */ (
    document.querySelector(`input[aria-label=${JSON.stringify(label)}]`)
  )?.value;
  return text && text.split(":").reduce((sum, part) => sum * 60 + +part, 0);
};
const probe = {
  /** Null until the recording can be used. */
  state() {
    if (!canvas?.dataset.view || document.body.textContent.includes("Reading the recording")) return null;
    const sections = [];
    for (let n = 1; document.querySelector(`[aria-label="Section ${n}"]`); n++)
      sections.push([seconds(`Start of section ${n}`), seconds(`End of section ${n}`)]);
    const text = document.body.innerText.match(/([\d:.]+)\s*\/ [\d:.]+/)?.[1] ?? "0",
      back = button("Back to the marker");
    return {
      view: canvas.dataset.view.split(" ").map(Number),
      sections,
      playing: !!button("Pause"),
      moving: canvas.dataset.moving === "yes",
      marker: text.split(":").reduce((sum, part) => sum * 60 + +part, 0),
      lost: !back
        ? 0
        : back.getBoundingClientRect().x < canvas.getBoundingClientRect().x + canvas.clientWidth / 2
          ? -1
          : 1,
      pictures: canvas.seen?.size ?? 0,
    };
  },
  /** Counts the views from here on. */
  count() {
    canvas.watch?.disconnect();
    const seen = (canvas.seen = new Set());
    canvas.watch = new MutationObserver(() => seen.add(canvas.dataset.view));
    canvas.watch.observe(canvas, { attributeFilter: ["data-view"] });
  },
  /** Brings the waveform or a button to the middle of the window and gives its place there. */
  place(name) {
    const e = name ? button(name) : canvas;
    if (!e) return null;
    e.scrollIntoView({ block: "center", behavior: "instant" });
    const { x, y, width, height } = e.getBoundingClientRect();
    return { x, y, width, height };
  },
  /** For keys. */
  focus: () => canvas.focus(),
  /** Forgets what was drawn and begins again. */
  reset() {
    // The page keeps where it was when it goes away. Not this time.
    Storage.prototype.setItem = () => {};
    localStorage.clear();
    location.reload();
  },
};
