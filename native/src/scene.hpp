// Turns a recording and its timeline into strokes, the one shape that the graphics card draws.
#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <numbers>
#include <span>
#include <utility>
#include <vector>

#include "notes.hpp"
#include "peaks.hpp"
#include "timeline.hpp"

namespace annotate {

/// A thick line from a to b in pixels, with ends that are cut straight. With a negative width they are round.
struct Stroke {
  float ax, ay, bx, by, width;
  std::uint32_t color;  // red, green, blue and alpha, from the lowest byte up
};
static_assert(sizeof(Stroke) == 24);

/// `note` is the first of the notes, one for each that can be found, from the lowest up.
enum class Color : std::uint8_t {
  wave,
  loud,
  section,
  chosen,
  edge,
  playhead,
  grid,
  shade,
  note,
  count = note + Notes::highest - Notes::lowest + 1
};
using Palette = std::array<std::uint32_t, static_cast<std::size_t>(Color::count)>;

/// How the waveform looks. Very near, all of them show the curve itself.
enum class Look : std::uint8_t {
  exact,   // each column of the screen shows all that is in it, and no sample is ever left out
  smooth,  // a soft outline around it
  bars,
};

/// A note with its place among those that sound with it: `row` 0 of `rows` is on top.
struct Placed : Note {
  int row = 0, rows = 1;
};
/// The notes that are known by now. They come in parts, in any order.
class Tune {
 public:
  void add(const Note& n) {
    // A note that goes on over the end of a part is one note.
    constexpr double gap = 0.06;
    Note all = n;
    std::erase_if(notes_, [&](const Note& o) {
      if (o.pitch != n.pitch || o.from > n.to + gap || o.to < n.from - gap) return false;
      all.from = std::min(all.from, o.from), all.to = std::max(all.to, o.to);
      all.strength = std::max(all.strength, o.strength);
      return true;
    });
    notes_.insert(std::ranges::upper_bound(notes_, all.from, {}, &Note::from), all);
    old_ = true;
  }
  void clear() { notes_.clear(), old_ = true; }
  /// Those that sound between two times, and maybe some more. The first one comes first.
  [[nodiscard]] std::span<const Placed> between(double from, double to) {
    if (old_) place();
    const auto a = std::ranges::lower_bound(placed_, from - longest_, {}, &Note::from);
    const auto b = std::ranges::lower_bound(placed_, to, {}, &Note::from);
    return a < b ? std::span<const Placed>(a, b) : std::span<const Placed>{};
  }

 private:
  /// It looks at all notes and not only at those on the screen, so none changes its place while the view moves.
  void place() {
    old_ = false, longest_ = 0;
    placed_.clear();
    for (const auto& n : notes_) placed_.push_back({n});
    constexpr double together = 0.08;  // what begins within this time is a chord
    for (std::size_t i = 0; i < placed_.size(); ++i) {
      // The end of a note that only rings into the next one is left out. Otherwise a melody would look like chords.
      auto& n = placed_[i];
      for (std::size_t k = i + 1; k < placed_.size() && placed_[k].from < n.to; ++k)
        if (placed_[k].from > n.from + together && n.to - placed_[k].from < std::max(0.15, 0.3 * (n.to - n.from))) {
          n.to = placed_[k].from;
          break;
        }
      longest_ = std::max(longest_, n.to - n.from);
    }
    std::vector<std::size_t> order;
    std::vector<double> ends;
    for (std::size_t i = 0; i < placed_.size();) {
      // All that hangs together shares the height.
      const std::size_t first = i;
      ends.clear();
      for (double end = placed_[i].to; i < placed_.size() && (i == first || placed_[i].from < end);) {
        order.clear();
        const double begin = placed_[i].from;
        for (; i < placed_.size() && placed_[i].from <= begin + together && (order.empty() || placed_[i].from < end);
             ++i)
          order.push_back(i), end = std::max(end, placed_[i].to);
        std::ranges::sort(order, std::greater{}, [&](std::size_t k) { return placed_[k].pitch; });
        for (const auto k : order) {
          auto row = std::ranges::find_if(ends, [&](double e) { return e <= placed_[k].from; });
          if (row == ends.end()) row = ends.insert(row, 0);
          *row = placed_[k].to;
          placed_[k].row = static_cast<int>(row - ends.begin());
        }
      }
      for (std::size_t k = first; k < i; ++k) placed_[k].rows = static_cast<int>(ends.size());
    }
  }
  std::vector<Note> notes_;
  std::vector<Placed> placed_;
  double longest_ = 0;
  bool old_ = false;
};
/// The name of a note, at its place.
struct Label {
  double x, y;
  int pitch;
};

struct Recording {
  double rate = 1;
  std::size_t samples = 0;
  std::vector<Peaks> channels;
  float loudest = 0;
};

/// Reads samples of a channel, from a position on.
template <class F>
concept Reader = std::invocable<F&, std::size_t, std::size_t, std::span<float>>;

class Scene {
 public:
  /// Below this many samples in a column, the samples themselves are drawn.
  static constexpr double close = 2;

  Palette colors{};
  Look look = Look::exact;
  bool notes = true;
  Tune tune;
  std::vector<Stroke> strokes;
  std::vector<Label> labels;
  /// Has to be called when something else than the view has changed: the recording, a colour, the look or the notes.
  void changed() { kept_ = {}, whole_ = {}; }

  template <Reader Read>
  void draw(const Timeline& t, const Recording& r, Read&& read) {
    strokes.clear();
    const double top = t.top(), bottom = t.bottom(), px = std::max(1.0, std::round(t.scale()));
    const double step = t.tick();
    for (double s = std::ceil(t.from() / step) * step; s <= t.to(); s += step)
      down(std::floor(t.x(s)) + px / 2, top - 5 * px, bottom, px, Color::grid);

    const auto lanes = static_cast<double>(std::max<std::size_t>(r.channels.size(), 1));
    // While only the marker moves, the waveform is the one from before.
    const Kept now{t.from(), t.to(), t.width(), t.height(), t.scale()};
    if (now != kept_) {
      kept_ = now;
      std::swap(strokes, others_);
      strokes.clear();
      for (std::size_t c = 0; c < r.channels.size(); ++c) {
        const double height = (bottom - top) / lanes, middle = top + height * (static_cast<double>(c) + 0.5);
        across(0, t.width(), middle, px, Color::grid);
        wave(t, r, c, {t.from() * r.rate, t.to() * r.rate}, middle, height / 2 - 2 * px, read);
        if (c) across(0, t.width(), top + height * static_cast<double>(c), px, Color::grid);
      }
      std::swap(strokes, waves_);
      std::swap(strokes, others_);
    }
    tones(t, px);
    strokes.insert(strokes.end(), waves_.begin(), waves_.end());

    for (std::size_t i = 0; i < t.sections.size(); ++i)
      if (static_cast<int>(i) != t.selected) section(t, t.sections[i], false, px);
    if (t.selected >= 0 && static_cast<std::size_t>(t.selected) < t.sections.size())
      section(t, t.sections[static_cast<std::size_t>(t.selected)], true, px);
    if (t.made) section(t, *t.made, true, px);
    if (const double x = t.x(t.playhead); x >= -px && x <= t.width() + px) down(x, 0, bottom, 2 * px, Color::playhead);

    // The whole recording, with the part above marked.
    const double low = bottom + 4 * px, high = t.height(), middle = (low + high) / 2, whole = t.duration();
    if (const Kept all{0, 0, t.width(), t.height(), t.scale()}; all != whole_) {
      whole_ = all;
      const std::size_t begin = strokes.size();
      if (!r.channels.empty()) outline(r, middle, (high - low) / 2 - px, t.width(), t.scale());
      outline_.assign(strokes.begin() + static_cast<std::ptrdiff_t>(begin), strokes.end());
    } else {
      strokes.insert(strokes.end(), outline_.begin(), outline_.end());
    }
    const auto at = [&](double s) { return s / whole * t.width(); };
    for (const auto& s : t.sections)
      across(at(s.from), std::max(at(s.to), at(s.from) + px), high - px, 2 * px, Color::edge);
    const double left = at(t.from()), right = at(t.to());
    if (left > 0) across(0, left, middle, high - low, Color::shade);
    if (right < t.width()) across(right, t.width(), middle, high - low, Color::shade);
    down(at(t.playhead), low, high, px, Color::playhead);
  }

 private:
  struct Window {
    double from, to;  // in samples
  };
  struct Kept {
    double from = -1, to = -1, width = 0, height = 0, scale = 0;
    bool operator==(const Kept&) const = default;
  };
  void put(double ax, double ay, double bx, double by, double width, std::uint32_t color) {
    strokes.push_back({static_cast<float>(ax), static_cast<float>(ay), static_cast<float>(bx), static_cast<float>(by),
                       static_cast<float>(width), color});
  }
  void put(double ax, double ay, double bx, double by, double width, Color c) {
    put(ax, ay, bx, by, width, colors[static_cast<std::size_t>(c)]);
  }
  /// Each note is a section with a colour of its own, behind the waveform. Its name is in the part that can be seen.
  void tones(const Timeline& t, double px) {
    labels.clear();
    if (!notes) return;
    const double wide = 26 * t.scale(), tall = 14 * t.scale(), height = t.bottom() - t.top();
    for (const auto& n : tune.between(t.from(), t.to())) {
      const double from = t.x(n.from), to = t.x(n.to) - px;  // with a gap before the next one
      const double left = std::max(from, -px), right = std::min(to, t.width() + px);
      if (right <= left || n.pitch < Notes::lowest || n.pitch > Notes::highest) continue;
      const double each = height / n.rows, top = t.top() + each * n.row,
                   bottom = top + each - (n.row + 1 < n.rows ? px : 0);
      const auto color =
          colors[static_cast<std::size_t>(Color::note) + static_cast<std::size_t>(n.pitch - Notes::lowest)];
      put(left, (top + bottom) / 2, right, (top + bottom) / 2, bottom - top, fade(color, 0.2));
      put(left, top + px, right, top + px, 2 * px, fade(color, 0.85));
      // It stays at the left side of the screen while its note goes by, and leaves with the end of it.
      if (to - from >= wide && each >= tall && from < t.width())
        labels.push_back({std::min(std::max(from, 0.0), to - wide), top + 2 * px, n.pitch});
    }
  }
  [[nodiscard]] static std::uint32_t fade(std::uint32_t color, double by) {
    return (color & 0xFFFFFFU) | static_cast<std::uint32_t>(std::lround((color >> 24U) * std::clamp(by, 0.0, 1.0)))
                                     << 24U;
  }
  void down(double x, double from, double to, double width, Color c) { put(x, from, x, to, width, c); }
  void across(double from, double to, double y, double width, Color c) { put(from, y, to, y, width, c); }
  void section(const Timeline& t, const Section& s, bool chosen, double px) {
    const double left = std::max(t.x(s.from), -4 * px), right = std::min(t.x(s.to), t.width() + 4 * px);
    if (left > t.width() || right < 0) return;
    const double middle = (t.top() + t.bottom()) / 2, height = t.bottom() - t.top();
    across(left, right, middle, height, chosen ? Color::chosen : Color::section);
    for (const double x : {left, right}) {
      down(x, t.top(), t.bottom(), (chosen ? 2 : 1) * px, Color::edge);
      if (chosen && t.editable) down(x, middle - 11 * px, middle + 11 * px, 6 * px, Color::edge);
    }
  }
  /// One column of the screen: all that the samples reach in it, and how loud they are. Heights are in pixels.
  void column(double x, double high, double low, double loud, double middle) {
    // A line of at least one pixel, so silence can be seen as well.
    const double grow = std::max(0.0, 1 - (high - low)) / 2;
    high += grow, low -= grow;
    put(x + 0.5, middle - high, x + 0.5, middle - low, 1, Color::wave);
    loud = std::min(loud, std::max(high, -low));
    if (const double up = std::min(high, loud), down = std::max(low, -loud); up > down && loud > 0.25)
      put(x + 0.5, middle - up, x + 0.5, middle - down, 1, Color::loud);
  }
  void outline(const Recording& r, double middle, double height, double width, double scale) {
    const auto count = (r.samples + Peaks::block - 1) / Peaks::block;
    const auto blocks = static_cast<double>(count);
    const double tall = r.loudest > 0 ? height / static_cast<double>(r.loudest) : height;
    shapes_.clear();
    for (double x = 0; x < width; ++x) {
      const auto from = static_cast<std::size_t>(x / width * blocks);
      Range all;
      for (const auto& c : r.channels)
        all.add(c.blocks(from, std::max(from + 1, static_cast<std::size_t>((x + 1) / width * blocks))));
      shapes_.push_back(all.count ? Shape{all.low, all.high, all.rms()} : Shape{});
    }
    fill(narrow(scale));
    for (std::size_t x = 0; x < shapes_.size(); ++x) {
      const auto& now = shapes_[x];
      column(static_cast<double>(x), now.high * tall, now.low * tall, now.loud * tall, middle);
    }
  }
  template <Reader Read>
  void wave(const Timeline& t, const Recording& r, std::size_t c, Window w, double middle, double height, Read&& read) {
    if (!r.samples) return;
    const double each = (w.to - w.from) / t.width(), tall = r.loudest > 0 ? height / static_cast<double>(r.loudest) : 0;
    const auto place = [&](double x) {
      return static_cast<std::size_t>(std::clamp(std::floor(w.from + x * each), 0.0, static_cast<double>(r.samples)));
    };
    if (each >= close) {
      if (look == Look::exact) return columns(t, r, c, w, middle, tall, read);
      if (look == Look::smooth) return smooth(t, r, c, w, middle, tall, read);
      return bars(t, r, c, w, middle, tall, read);
    }
    // Some more samples at each side, because the curve depends on them.
    const std::size_t first = place(0) - std::min<std::size_t>(place(0), reach + 1);
    const std::size_t last = std::min(place(t.width()) + reach + 2, r.samples);
    if (first >= last) return;
    samples_.resize(last - first);
    read(c, first, std::span(samples_));
    curve(t, std::span<const float>(samples_), first, w.from, each, middle, tall, r.samples);
  }

  // Why nothing flickers while the view moves: a column of the screen holds other samples in each picture. If it were
  // drawn from those alone, a peak would jump from column to column, and near lines would shimmer. So the recording is
  // cut into parts that stay the same wherever the view is, a power of two samples long. What is drawn is a smooth
  // function of where they are, and between two sizes of parts, both are mixed. The graphics card does the same with a
  // picture that is far away.
  struct Parts {
    std::ptrdiff_t low = 0;  // the number of the first one
    double size = 1;         // in samples
    std::vector<Range> all;
    [[nodiscard]] const Range& at(std::ptrdiff_t k) const {
      return all[static_cast<std::size_t>(std::clamp<std::ptrdiff_t>(k - low, 0, std::ssize(all) - 1))];
    }
  };
  /// Fills `fine_` with the parts of a size that are on the screen and some more, and `rough_` with those twice as
  /// long.
  template <Reader Read>
  void cut(const Recording& r, std::size_t c, Window w, double step, Read&& read) {
    const auto size = static_cast<std::ptrdiff_t>(step), end = static_cast<std::ptrdiff_t>(r.samples);
    const auto low = (static_cast<std::ptrdiff_t>(std::floor(w.from / step / 2)) - 4) * 2;
    const auto high = (static_cast<std::ptrdiff_t>(std::ceil(w.to / step / 2)) + 4) * 2;
    constexpr auto block = static_cast<std::ptrdiff_t>(Peaks::block);
    const bool near = size < block;
    const auto first = std::clamp<std::ptrdiff_t>(low * size, 0, end),
               last = std::clamp<std::ptrdiff_t>(high * size, 0, end);
    if (near) samples_.resize(static_cast<std::size_t>(last - first));
    if (near && last > first) read(c, static_cast<std::size_t>(first), std::span(samples_));
    fine_ = {low, step, std::move(fine_.all)}, rough_ = {low / 2, step * 2, std::move(rough_.all)};
    fine_.all.assign(static_cast<std::size_t>(high - low), {}), rough_.all.assign(fine_.all.size() / 2, {});
    for (std::size_t i = 0; i < fine_.all.size(); ++i) {
      const auto k = low + static_cast<std::ptrdiff_t>(i);
      const auto a = std::clamp(k * size, first, last), b = std::clamp((k + 1) * size, first, last);
      if (b <= a) continue;
      if (near)
        fine_.all[i].add(std::span<const float>(samples_).subspan(static_cast<std::size_t>(a - first),
                                                                  static_cast<std::size_t>(b - a)));
      else
        fine_.all[i] = r.channels[c].blocks(static_cast<std::size_t>(a / block),
                                            static_cast<std::size_t>((b + block - 1) / block));
      rough_.all[i / 2].add(fine_.all[i]);
    }
  }
  struct Shape {
    double low = 0, high = 0, loud = 0;
    [[nodiscard]] Shape mix(const Shape& o, double f) const {
      return {std::lerp(low, o.low, f), std::lerp(high, o.high, f), std::lerp(loud, o.loud, f)};
    }
  };
  template <Reader Read>
  void columns(const Timeline& t, const Recording& r, std::size_t c, Window w, double middle, double tall,
               Read&& read) {
    const double each = (w.to - w.from) / t.width(), fit = std::log2(each / 2), level = std::floor(fit);
    const auto gap = narrow(t.scale());
    const auto more = static_cast<double>(4 * gap);
    cut(r, c, {w.from - more * each, w.to + more * each}, std::exp2(level), read);
    // What is in the column counts in full. What is beside it counts less the farther away it is, up to one column.
    // There it has lost the whole height of the picture, so it comes and goes without a jump.
    const double fall = 2 * static_cast<double>(r.loudest) / each;
    const auto look_at = [&](const Parts& p, double from) {
      const double to = from + each;
      const auto a = static_cast<std::ptrdiff_t>(std::floor((from - each) / p.size));
      const auto b = static_cast<std::ptrdiff_t>(std::ceil((to + each) / p.size));
      Range all;
      double power = 0, count = 0;
      for (auto k = a; k < b; ++k) {
        const auto& o = p.at(k);
        if (!o.count) continue;
        const double left = static_cast<double>(k) * p.size, gap = std::max({0.0, from - left - p.size, left - to});
        const auto down = static_cast<float>(gap * fall);
        const double weight = std::max(0.0, 1 - gap / each);
        all.low = std::min(all.low, o.low + down), all.high = std::max(all.high, o.high - down);
        power += weight * o.power, count += weight * static_cast<double>(o.count);
      }
      return count > 0 ? Shape{all.low, all.high, std::sqrt(power / count)} : Shape{};
    };
    // Some more columns at each side, so what comes in there does not change those that are here.
    shapes_.clear();
    for (double x = -more; x < t.width() + more; ++x) {
      const double from = w.from + x * each;
      shapes_.push_back(look_at(fine_, from).mix(look_at(rough_, from), fit - level));
    }
    fill(gap);
    for (double x = 0; x < t.width(); ++x) {
      if (w.from + x * each >= static_cast<double>(r.samples)) break;
      const auto& now = shapes_[static_cast<std::size_t>(x + more)];
      column(x, now.high * tall, now.low * tall, now.loud * tall, middle);
    }
  }
  /// Half of a gap that is too narrow to be seen, in columns.
  [[nodiscard]] static std::ptrdiff_t narrow(double scale) { return std::max(1L, std::lround(1.5 * scale)); }
  /// A tone whose waves are a few columns wide shows another part of a wave in each column. The tips would look like a
  /// comb, and the comb like a pattern of its own that changes with every zoom. So gaps between tips are filled when
  /// they are not wider than `2 * gap` columns. No tip gets lower, and wider gaps stay what they are.
  void fill(std::ptrdiff_t gap) {
    const auto count = std::ssize(shapes_);
    const auto pass = [&](double Shape::* side, auto&& most) {
      other_.resize(shapes_.size());
      for (std::ptrdiff_t x = 0; x < count; ++x) {
        double now = shapes_[static_cast<std::size_t>(x)].*side;
        for (auto k = std::max<std::ptrdiff_t>(x - gap, 0); k <= std::min(x + gap, count - 1); ++k)
          now = most(now, shapes_[static_cast<std::size_t>(k)].*side);
        other_[static_cast<std::size_t>(x)] = now;
      }
      for (std::size_t x = 0; x < shapes_.size(); ++x) shapes_[x].*side = other_[x];
    };
    const auto larger = [](double a, double b) { return std::max(a, b); };
    const auto smaller = [](double a, double b) { return std::min(a, b); };
    pass(&Shape::high, larger), pass(&Shape::high, smaller);
    pass(&Shape::low, smaller), pass(&Shape::low, larger);
    other_.resize(shapes_.size());
    for (std::ptrdiff_t x = 0; x < count; ++x) {
      double power = 0, weight = 0;
      for (auto k = std::max<std::ptrdiff_t>(x - 2 * gap, 0); k <= std::min(x + 2 * gap, count - 1); ++k) {
        const double part = 1 - std::abs(static_cast<double>(k - x)) / static_cast<double>(2 * gap + 1);
        const double loud = shapes_[static_cast<std::size_t>(k)].loud;
        power += part * loud * loud, weight += part;
      }
      other_[static_cast<std::size_t>(x)] = std::sqrt(power / weight);
    }
    // Beside a tone there is silence, and the loudness of the tone must not reach into it.
    for (std::size_t x = 0; x < shapes_.size(); ++x)
      shapes_[x].loud = std::min(other_[x], std::max(shapes_[x].high, -shapes_[x].low));
  }
  /// The sound between the samples. A straight line from one to the next is not what is heard. This is: the only curve
  /// through all of them that has no tone which the recording could not hold.
  void curve(const Timeline& t, std::span<const float> all, std::size_t first, double from, double each, double middle,
             double tall, std::size_t samples) {
    const double px = std::max(1.0, std::round(t.scale()));
    const auto value = [&](std::ptrdiff_t i) {
      const auto at = std::clamp<std::ptrdiff_t>(i - static_cast<std::ptrdiff_t>(first), 0, std::ssize(all) - 1);
      const float v = all[static_cast<std::size_t>(at)];
      return static_cast<double>(v == v ? v : 0);
    };
    const auto between = [&](double at) {
      const double low = std::floor(at), off = at - low;
      const auto i = static_cast<std::ptrdiff_t>(low);
      if (off < 1e-6) return value(i);
      double sum = 0, weight = 0;
      const double wave = std::sin(std::numbers::pi * off) / std::numbers::pi;
      for (int k = -reach + 1; k <= reach; ++k) {
        const double far = off - k, window = std::cos(std::numbers::pi / 2 * far / reach);
        const double part = (k % 2 ? -wave : wave) / far * window * window;
        sum += part * value(i + k), weight += part;
      }
      return sum / weight;
    };
    const double last = static_cast<double>(samples) - 1;
    const auto y = [&](double at) { return middle - between(std::clamp(at, 0.0, last)) * tall; };
    // Sample 0 is in the middle of its own time, as everywhere here.
    // With many samples in a column, the curve goes up and down inside of it. Four looks at each keep its peaks.
    const double part = 1 / std::max(1.0, std::ceil(each * 4 - 0.5));
    double was = y(from - 0.5);
    for (double x = 0; x < t.width(); x += part) {
      const double at = from + (x + part) * each - 0.5;
      const double now = y(at);
      if (at >= 0 && at - each * part <= last) put(x, was, x + part, now, 1.5 * px, Color::loud);
      was = now;
    }
    if (each >= 0.12 / t.scale()) return;
    for (auto i = static_cast<std::size_t>(std::max(0.0, std::floor(from))); i < samples; ++i) {
      const double x = (static_cast<double>(i) + 0.5 - from) / each;
      if (x > t.width() + 3 * px) break;
      put(x, y(static_cast<double>(i)), x + 0.01, y(static_cast<double>(i)), -5 * px, Color::loud);
    }
  }
  /// A soft outline.
  template <Reader Read>
  void smooth(const Timeline& t, const Recording& r, std::size_t c, Window w, double middle, double tall, Read&& read) {
    const double each = (w.to - w.from) / t.width(), fit = std::log2(each * 4 * t.scale()), level = std::floor(fit);
    cut(r, c, w, std::exp2(level), read);
    const auto shape = [&](const Parts& p, std::ptrdiff_t k) {
      const auto& o = p.at(k);
      return o.count ? Shape{o.low, o.high, o.rms()} : Shape{};
    };
    // A cubic spline that stays within its points. Each point reaches as far as its neighbours, so no peak is cut off
    // by more than the softness itself.
    const auto wide = [&](const Parts& p, std::ptrdiff_t k) {
      Shape out = shape(p, k);
      for (const auto o : {shape(p, k - 1), shape(p, k + 1)})
        out.low = std::min(out.low, (o.low + out.low) / 2), out.high = std::max(out.high, (o.high + out.high) / 2);
      return out;
    };
    const auto look_at = [&](const Parts& p, double at) {
      const double place = at / p.size - 0.5, base = std::floor(place), f = place - base;
      const std::array<double, 4> by{(1 - f) * (1 - f) * (1 - f) / 6, (3 * f * f * f - 6 * f * f + 4) / 6,
                                     (-3 * f * f * f + 3 * f * f + 3 * f + 1) / 6, f * f * f / 6};
      Shape out;
      for (std::size_t i = 0; i < 4; ++i) {
        const auto s = wide(p, static_cast<std::ptrdiff_t>(base) - 1 + static_cast<std::ptrdiff_t>(i));
        out.low += by[i] * s.low, out.high += by[i] * s.high, out.loud += by[i] * s.loud;
      }
      return out;
    };
    for (double x = 0; x < t.width(); ++x) {
      const double at = w.from + (x + 0.5) * each;
      if (at >= static_cast<double>(r.samples)) break;
      const auto s = look_at(fine_, at).mix(look_at(rough_, at), fit - level);
      column(x, s.high * tall, s.low * tall, s.loud * tall, middle);
    }
  }
  template <Reader Read>
  void bars(const Timeline& t, const Recording& r, std::size_t c, Window w, double middle, double tall, Read&& read) {
    // A bar has 4 to 8 CSS pixels. Before they get too near to each other, each two become one.
    const double each = (w.to - w.from) / t.width(), fit = std::log2(each * 4 * t.scale()), level = std::ceil(fit);
    cut(r, c, w, std::exp2(level), read);
    const double wide = fine_.size / each, near = std::clamp((fit - level + 0.35) / 0.35, 0.0, 1.0);
    const double one = near * near * (3 - 2 * near);
    const auto tip = [&](const Range& o) { return std::max(std::abs(o.low), std::abs(o.high)) * tall; };
    for (std::size_t i = 0; i < fine_.all.size(); ++i) {
      const auto& own = fine_.all[i];
      const auto& both = rough_.all[i / 2];
      const auto k = fine_.low + static_cast<std::ptrdiff_t>(i);
      const bool second = i % 2;
      if (!own.count) continue;
      const double at =
          (static_cast<double>(k) * fine_.size - w.from) / each + wide / 2 + (second ? 0 : one * wide / 2);
      if (at < -wide || at > t.width() + wide) continue;
      // The first one grows into the new one, and the second one goes away.
      const double thick = std::max(1.0, wide * 0.62 * (second ? 1 - one : 1 + one)), share = second ? 0 : one;
      const double most = std::max(std::lerp(tip(own), tip(both), share), thick / 2);
      const double loud = std::clamp(std::lerp<double>(own.rms(), both.rms(), share) * tall, thick / 2, most);
      for (const auto& [far, color] : {std::pair{most, Color::wave}, {loud, Color::loud}}) {
        const double half = std::max(far - thick / 2, 0.005);
        const auto paint = colors[static_cast<std::size_t>(color)];
        put(at, middle - half, at, middle + half, -thick, second ? fade(paint, 1 - one) : paint);
      }
    }
  }
  static constexpr int reach = 8;  // so many samples at each side make the curve
  Parts fine_, rough_;
  std::vector<Shape> shapes_;
  std::vector<double> other_;
  std::vector<Stroke> waves_, outline_, others_;
  Kept kept_, whole_;
  std::vector<float> samples_;
};

}  // namespace annotate
