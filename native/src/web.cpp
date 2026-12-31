// The part that a browser sees. page/engine.ts holds the other side. Each canvas has an instance of its own.
#include <cstdint>
#include <cstdlib>
#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "notes.hpp"
#include "rate.hpp"
#include "scene.hpp"
#include "sha256.hpp"
#include "timeline.hpp"

#define IMPORT(name) __attribute__((import_module("env"), import_name(name))) extern "C"
#define EXPORT(name) __attribute__((export_name(name))) extern "C"

/// Copies samples that the browser decoded.
IMPORT("samples") void page_samples(std::size_t channel, std::size_t from, float* to, std::size_t count);
/// Puts a time at the ruler.
IMPORT("label") void page_label(double x, double seconds, double step);
/// Puts the name of a note over the waveform.
IMPORT("name") void page_name(double x, double y, int pitch);
/// Hands over a note that was found.
IMPORT("found") void page_found(double from, double to, int pitch, double strength);
IMPORT("event") void page_event(int kind, int index, double from, double to);

// Nothing here throws, and there is no terminal to write to. The page catches the trap. With these, the module asks the
// page for events and samples only, and for nothing of an operating system.
#include "reactor.hpp"

namespace {
using namespace annotate;

Timeline timeline;
Recording recording;
Scene scene;
Sha256 sha;
std::optional<Notes> finder;
std::vector<std::uint8_t> shared;
void tell() {
  for (const auto& e : timeline.events) page_event(static_cast<int>(e.kind), e.index, e.from, e.to);
  timeline.events.clear();
}
}  // namespace

/// Memory that the page writes to before a call. It is the same until a call asks for more.
EXPORT("room") void* room(std::size_t size) {
  if (shared.size() < size) shared.resize(size);
  return shared.data();
}

EXPORT("shaStart") void sha_start() { sha = {}; }
EXPORT("shaAdd") void sha_add(std::size_t size) { sha.add(std::span(shared).first(size)); }
EXPORT("shaEnd") const void* sha_end() {
  static std::array<std::uint8_t, 32> out;
  out = sha.finish();
  return out.data();
}
EXPORT("rate") std::uint32_t rate(std::size_t size) { return sample_rate(std::span(shared).first(size)); }

/// Begins a recording. Without channels there is only a timeline.
EXPORT("record") void record(std::size_t channels, std::size_t samples, double rate, double seconds) {
  recording = {rate, samples, {}, 0};
  recording.channels.reserve(channels);
  for (std::size_t c = 0; c < channels; ++c) recording.channels.emplace_back(samples);
  timeline.record(seconds, 16 / rate);
  scene.tune.clear(), scene.changed();
}
/// Takes in the next samples of a channel, which the page has put into `room`. They have to come in order.
EXPORT("read") void read(std::size_t channel, std::size_t count) {
  recording.channels[channel].add({reinterpret_cast<const float*>(shared.data()), count});
}
/// What `read` has made of a channel, for the engine that draws. `peaksSize` is in bytes.
EXPORT("peaks") const void* peaks(std::size_t channel) { return recording.channels[channel].bytes().data(); }
EXPORT("peaksSize") std::size_t peaks_size(std::size_t channel) { return recording.channels[channel].bytes().size(); }
/// Takes that in, from `room`.
EXPORT("take") bool take(std::size_t channel, std::size_t size) {
  auto got = Peaks::from(std::as_bytes(std::span(shared)).first(size), recording.samples);
  if (!got) return false;
  recording.channels[channel] = std::move(*got);
  return true;
}
/// Finds the notes in a part of a recording. Its samples are in `room` and begin `before` seconds ahead of it.
EXPORT("listen") void listen(std::size_t count, double rate, double before, double length) {
  static double known = 0;
  if (!finder || known != rate) finder.emplace(known = rate);
  for (const auto& n : finder->find({reinterpret_cast<const float*>(shared.data()), count}, before, length))
    page_found(n.from, n.to, n.pitch, static_cast<double>(n.strength));
}
/// So many seconds before and after a part help to understand it.
EXPORT("around") double around() { return Notes::around; }

EXPORT("finish") void finish() {
  for (auto& c : recording.channels) {
    c.finish();
    if (const auto all = c.all(); all.count)
      recording.loudest = std::max({recording.loudest, std::abs(all.low), std::abs(all.high)});
  }
  scene.changed();
}

EXPORT("resize") void resize(double width, double height, double scale) { timeline.resize(width, height, scale); }
EXPORT("color") void color(std::size_t which, std::uint32_t value) {
  if (which < scene.colors.size()) scene.colors[which] = value, scene.changed();
}
EXPORT("edit") void edit(bool on) { timeline.editable = on; }
EXPORT("sections") void sections(std::size_t count) { timeline.sections.resize(count); }
EXPORT("section") void section(std::size_t index, double from, double to) {
  if (index < timeline.sections.size()) timeline.sections[index] = {from, to};
}
EXPORT("select") void select(int index) { timeline.selected = index; }
/// How the waveform looks, as `Look` counts, and whether it shows notes.
EXPORT("look") void look(int look, bool notes) {
  scene.look = static_cast<Look>(look), scene.notes = notes, scene.changed();
}
EXPORT("note") void note(double from, double to, int pitch, double strength) {
  scene.tune.add({from, to, pitch, static_cast<float>(strength)}), scene.changed();
}
// The head of timeline.hpp says who decides what is on the screen.
EXPORT("calm") void calm(bool on) { timeline.calm = on; }
EXPORT("play") void play(double seconds, bool playing) { timeline.play(seconds, playing); }
EXPORT("placed") void placed(double seconds, bool playing) { timeline.placed(seconds, playing); }
EXPORT("go") void go(double from, double to) { timeline.go(from, to), timeline.looked(); }
EXPORT("show") void show(double from, double to) { timeline.show(from, to), timeline.looked(); }
EXPORT("closer") void closer(double factor) { timeline.closer(factor); }
EXPORT("zoom") void zoom(double factor, double x) { timeline.zoom(factor, x), timeline.looked(); }
EXPORT("pan") void pan(double by) { timeline.pan(by), timeline.looked(); }
EXPORT("lost") int lost() { return timeline.lost(); }
EXPORT("moving") bool moving() { return timeline.moving(); }
EXPORT("from") double from() { return timeline.from(); }
EXPORT("to") double to() { return timeline.to(); }
EXPORT("goalFrom") double goal_from() { return timeline.goal().from; }
EXPORT("goalTo") double goal_to() { return timeline.goal().to; }

EXPORT("down") void down(int id, double x, double y, bool touch) { timeline.down(id, x, y, touch), tell(); }
EXPORT("move") void move(int id, double x, double y) { timeline.move(id, x, y), tell(); }
EXPORT("up") void up(int id, bool cancelled) { timeline.up(id, cancelled), tell(); }
EXPORT("step") bool step(double time) {
  const bool more = timeline.step(time);
  tell();
  return more;
}
EXPORT("onEdge") bool on_edge(double x, double y) { return timeline.on_edge(x, y); }
EXPORT("grabs") bool grabs(double x, double y) { return timeline.grabs(x, y); }

EXPORT("draw") void draw() {
  scene.draw(timeline, recording, [](std::size_t channel, std::size_t from, std::span<float> to) {
    page_samples(channel, from, to.data(), to.size());
  });
  for (const auto& l : scene.labels) page_name(l.x, l.y, l.pitch);
  const double step = timeline.tick();
  for (double s = std::ceil(timeline.from() / step) * step; s <= timeline.to(); s += step)
    page_label(timeline.x(s), s, step);
}

// A single instance stream consumed by every graphics backend.
EXPORT("strokes") const Stroke* strokes() { return scene.strokes.data(); }
EXPORT("strokeBytes") std::size_t stroke_bytes() { return scene.strokes.size() * sizeof(Stroke); }

// Mark button and film gestures share the same normalized media coordinates
// regardless of the browser's CSS size, zoom, input device or playback rate.
EXPORT("mark") const double* mark(double start, double stop) {
  static double span[2];
  if (std::abs(start - stop) < 0.01) return nullptr;
  span[0] = std::min(start, stop);
  span[1] = std::max(start, stop);
  return span;
}
EXPORT("region") const double* region(int mode, double x, double y, double w, double h, double dx, double dy) {
  static double box[4];
  // Modes 3..6 are NW, NE, SW, SE. For a dragged corner the opposite point stays fixed.
  if (mode >= 3) {
    const bool west = mode == 3 || mode == 5;
    const bool north = mode == 3 || mode == 4;
    dx += west ? x : x + w;
    dy += north ? y : y + h;
    if (west) x += w;
    if (north) y += h;
    mode = 0;
  }
  if (mode == 0) {
    const auto a = std::clamp(x, 0., 1.), b = std::clamp(y, 0., 1.);
    const auto c = std::clamp(dx, 0., 1.), d = std::clamp(dy, 0., 1.);
    x = std::min(a, c);
    y = std::min(b, d);
    w = std::abs(a - c);
    h = std::abs(b - d);
  } else if (mode == 1) {
    x = std::clamp(x + dx, 0., std::max(0., 1. - w));
    y = std::clamp(y + dy, 0., std::max(0., 1. - h));
  } else {
    w = std::min(1. - x, std::max(.01, w + dx));
    h = std::min(1. - y, std::max(.01, h + dy));
  }
  box[0] = x;
  box[1] = y;
  box[2] = w;
  box[3] = h;
  return box;
}

EXPORT("hit") bool hit(double x, double y, double w, double h, double at_x, double at_y) {
  return at_x >= x && at_x <= x + w && at_y >= y && at_y <= y + h;
}
EXPORT("during") bool during(double from, double to, double at) {
  return at >= from - 1e-3 && at <= to + 1e-3;
}
