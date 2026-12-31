// What part of the recording is on the screen, the sections on it, and what a finger or a mouse does to them.
// It knows nothing of browsers. All lengths are in pixels of the screen.
//
// Who decides what is on the screen. The view belongs either to the sound or to the person, never to both:
//
//  1. It is the sound's from the start, after Play, when the person puts the marker somewhere (a tap, a key, "Back to
//     the marker"), and when the marker is on the screen again.
//  2. It is the person's when they move it, and the marker is not on the screen as they let go. Every gesture counts:
//     scrolling, a pinch, the ruler, the part below, drawing a section, and choosing one in the list.
//  3. While a hand is on it, and for a second after, nothing else moves it.
//  4. The person's view never moves by itself. The sound's moves only while it plays, when the marker is about to
//     leave, and so far that the marker has room again. Very near, where that would be all the time, the marker stays
//     in the middle and the waveform runs through.
//  5. What a hand does happens at once. Everything else moves like a spring, so the person sees where it went.
#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <vector>

namespace annotate {

struct Section {
  double from = 0, to = 0;  // seconds
};

struct Event {
  enum class Kind : std::uint8_t {
    seek,     // `from` is the time
    select,   // `index`, or -1 for none
    change,   // a section while it is moved. An index after the last one is a new section
    done,     // the same, when the finger is lifted
    discard,  // a new section that became a pinch
  };
  Kind kind;
  int index = -1;
  double from = 0, to = 0;
};

class Timeline {
 public:
  // -- what there is ------------------------------------------------------------------------------------------------
  void record(double seconds, double shortest) {
    duration_ = std::max(seconds, 1e-3);
    shortest_ = std::min(shortest, duration_);
    away_ = gliding_ = playing_ = false, quiet_ = 0;
    show(0, duration_);
  }
  void resize(double width, double height, double scale) {
    width_ = std::max(width, 1.0), height_ = std::max(height, 1.0), scale_ = scale;
  }
  bool editable = false;
  bool calm = false;  // the person does not want things to move, so the view jumps
  int selected = -1;
  double playhead = 0;
  std::vector<Section> sections;
  std::optional<Section> made;  // a new section while it is drawn
  std::vector<Event> events;

  [[nodiscard]] double from() const { return from_; }
  [[nodiscard]] double to() const { return to_; }
  [[nodiscard]] double span() const { return to_ - from_; }
  [[nodiscard]] double duration() const { return duration_; }
  [[nodiscard]] double width() const { return width_; }
  [[nodiscard]] double height() const { return height_; }
  [[nodiscard]] double scale() const { return scale_; }
  /// The waveform is between these two. Above it is the ruler, below it the whole recording.
  [[nodiscard]] double top() const { return std::round(22 * scale_); }
  [[nodiscard]] double bottom() const { return height_ - std::round(30 * scale_); }
  [[nodiscard]] double x(double seconds) const { return (seconds - from_) / span() * width_; }
  [[nodiscard]] double seconds(double x) const { return from_ + x / width_ * span(); }

  // -- the view -----------------------------------------------------------------------------------------------------
  /// At once, as a hand does it.
  void show(double from, double to) {
    goal_ = fit(from, to);
    settle();
  }
  /// Like a spring. When it is told to go elsewhere on its way, it turns without a jolt.
  void go(double from, double to) {
    const auto next = fit(from, to);
    if (calm) return show(next.from, next.to);
    if (next.from == goal_.from && next.to == goal_.to) return;
    // How fast it is now. All of the motion is told from the goal, so it has to be told anew.
    const double now = span(), size = next.to - next.from, grow = zoom_.speed * now,
                 slide = shift_.speed + around_ * grow;
    goal_ = next;
    zoom_.off = std::log(now / size);
    // A zoom has a point that stays where it is. Most of the way is that, and the rest is a shift.
    double off = from_ - goal_.from;
    around_ = std::abs(now - size) > size * 1e-6 ? std::clamp(off / (now - size), -1.0, 0.0) : 0;
    off -= around_ * (now - size);
    // Over a long way nobody could see anything. It arrives from the right side all the same.
    if (const double most = 3 * std::max(now, size); std::abs(off) > 2 * most) off = std::copysign(most, off);
    shift_ = {off, slide - around_ * grow};
    moving_ = true;
    place();
  }
  /// Where the view will be when it has come to rest.
  [[nodiscard]] Section goal() const { return goal_; }
  [[nodiscard]] bool moving() const { return moving_; }
  /// What is at `x` stays there.
  void zoom(double factor, double x) {
    const double at = seconds(x), next = std::clamp(span() / factor, shortest_, duration_);
    const double start = at - x / width_ * next;
    show(start, start + next);
  }
  /// For a button. The marker stays where it is while the view follows it, or else the middle.
  void closer(double factor) {
    const double was = goal_.to - goal_.from, next = std::clamp(was / factor, shortest_, duration_);
    const double part = playing_ && !away_ && heard() ? (playhead - goal_.from) / was : 0.5;
    const double start = goal_.from + part * (was - next);
    go(start, start + next);
  }
  void pan(double by) { show(from_ + by / width_ * span(), to_ + by / width_ * span()); }

  /// A person has chosen what is on the screen. It is theirs, unless the marker is there.
  void looked() { away_ = !heard(), gliding_ = false, quiet_ = 1; }
  /// The marker was put somewhere, or playing began. That is what the person wants to see.
  void placed(double at, bool playing) {
    playhead = at, away_ = gliding_ = false, quiet_ = 0;
    if (heard()) return;
    // There is more room on the side that it goes on to.
    const double span = goal_.to - goal_.from, part = playing || at > goal_.to ? landing : 1 - landing;
    go(at - span * part, at + span * (1 - part));
  }
  /// Says where the sound is, before each picture.
  void play(double at, bool playing) {
    playhead = at, playing_ = playing;
    if (!playing || drag_ != Drag::none || fingers_[0].id >= 0 || quiet_ > 0) return void(gliding_ = false);
    if (heard()) away_ = false;
    if (away_) return void(gliding_ = false);
    const double span = goal_.to - goal_.from, part = (at - goal_.from) / span;
    if (span >= near) {
      gliding_ = false;
      if (part < 0 || part > safe) go(at - span * landing, at + span * (1 - landing));
      return;
    }
    if (!gliding_ && part >= 0 && part <= 0.5) return;
    const auto next = fit(at - span / 2, at + span / 2);
    const double by = next.from - goal_.from;
    if (gliding_ && by >= 0 && by < 0.25) {
      // The view rides along, and the spring only sees how far it is behind.
      goal_ = next;
      moving_ ? place() : settle();
    } else {
      go(next.from, next.to);
      if (!gliding_) shift_.speed -= 1;
      gliding_ = true;
    }
  }
  /// On which side of the view the marker is: -1, 1, or 0 when it can be seen.
  [[nodiscard]] int lost() const { return playhead < goal_.from ? -1 : playhead > goal_.to ? 1 : 0; }

  /// Lets `time` seconds pass, before each picture. Says whether there is more to come.
  bool step(double time) {
    quiet_ = std::max(0.0, quiet_ - time);
    const bool drawn = scroll(time);
    if (!moving_) return drawn;
    zoom_.pass(time), shift_.pass(time);
    place();
    const double pixel = span() / width_;
    if (zoom_.rests(1 / width_) && shift_.rests(pixel)) settle();
    return drawn || moving_;
  }

  // -- fingers and mice ---------------------------------------------------------------------------------------------
  void down(int id, double x, double y, bool touch) {
    const auto free = std::ranges::find(fingers_, -1, &Finger::id);
    if (free == fingers_.end()) return;
    *free = {id, x, y};
    if (fingers_[0].id >= 0 && fingers_[1].id >= 0) {
      if (drag_ == Drag::create) events.push_back({Event::Kind::discard, count()});
      if (drag_ == Drag::edge) sections[static_cast<std::size_t>(held_)] = before_;
      if (drag_ == Drag::edge) events.push_back({Event::Kind::done, held_, before_.from, before_.to});
      made.reset();
      show(from_, to_);
      drag_ = Drag::pinch;
      return;
    }
    start_ = hand_ = x;
    show(from_, to_);  // a hand stops the spring
    if (y >= bottom()) {
      drag_ = Drag::map;
      center(x);
    } else if (const auto edge = edge_at(x, y, touch); edge) {
      drag_ = Drag::edge;
      held_ = edge->index;
      before_ = sections[static_cast<std::size_t>(held_)];
      fixed_ = edge->start ? before_.to : before_.from;
      offset_ = this->x(edge->start ? before_.from : before_.to) - x;
      if (selected != held_) events.push_back({Event::Kind::select, selected = held_});
    } else {
      drag_ = y < top() || !editable ? Drag::pan : Drag::press;
    }
    moved_ = false;
  }
  void move(int id, double x, double y) {
    const auto f = std::ranges::find(fingers_, id, &Finger::id);
    if (id < 0 || f == fingers_.end()) return;
    const auto last = *f;
    if (drag_ == Drag::pinch) {
      const auto& other = fingers_[f == fingers_.begin() ? 1 : 0];
      const double was = std::max(std::abs(last.x - other.x), 24 * scale_);
      const double is = std::max(std::abs(x - other.x), 24 * scale_);
      const double middle = (last.x + other.x) / 2;
      zoom(is / was, middle);
      pan(middle - (x + other.x) / 2);
      *f = {id, x, y};
      return;
    }
    *f = {id, x, y};
    hand_ = x;
    if (std::abs(x - start_) > 4 * scale_) moved_ = true;
    if (drag_ == Drag::press && moved_) {
      drag_ = Drag::create;
      fixed_ = seconds(start_);
      offset_ = 0;
    }
    if (drag_ == Drag::pan) pan(last.x - x);
    if (drag_ == Drag::map) center(x);
    if (drag_ == Drag::create || drag_ == Drag::edge) reach();
  }
  /// Moves the view on while a section is drawn or changed near one of its sides, faster further out. The page calls it
  /// before each picture, as a part of `step`.
  bool scroll(double time) {
    if ((drag_ != Drag::create && drag_ != Drag::edge) || !moved_) return false;
    const double zone = std::min(32 * scale_, width_ / 6);
    double push = 0;
    // Only towards the side that the hand went to, so a section can begin beside the edge and be drawn away from it.
    if (hand_ < start_ && hand_ < zone) push = hand_ / zone - 1;
    if (hand_ > start_ && hand_ > width_ - zone) push = (hand_ - width_) / zone + 1;
    if (push == 0) return false;
    const double was = from_, by = std::clamp(push, -3.0, 3.0) * 0.5 * span() * time;
    show(from_ + by, to_ + by);
    if (time > 0 && from_ == was) return false;  // the recording ends here
    reach();
    return true;
  }
  /// `cancelled` means that the browser took the finger away, for example to scroll the page.
  void up(int id, bool cancelled) {
    const auto f = std::ranges::find(fingers_, id, &Finger::id);
    if (id < 0 || f == fingers_.end()) return;
    const auto last = *f;
    *f = {};
    if (drag_ == Drag::pinch) {
      // The other finger does nothing any more. Otherwise it would draw when only it is left.
      if (fingers_[0].id < 0 && fingers_[1].id < 0) drag_ = Drag::none;
      else drag_ = Drag::rest;
      looked();
      return;
    }
    const auto was = drag_;
    drag_ = Drag::none;
    if (was == Drag::map || (was != Drag::none && was != Drag::rest && moved_)) looked();
    if (was == Drag::create && cancelled) {
      made.reset();
      events.push_back({Event::Kind::discard, count()});
    } else if (was == Drag::create || was == Drag::edge) {
      auto& s = was == Drag::create ? *made : sections[static_cast<std::size_t>(held_)];
      if (cancelled) s = before_;
      events.push_back({Event::Kind::done, was == Drag::create ? count() : held_, s.from, s.to});
      made.reset();
    } else if (!cancelled && !moved_ && (was == Drag::press || was == Drag::pan)) {
      const double at = std::clamp(seconds(last.x), 0.0, duration_);
      if (last.y >= top()) events.push_back({Event::Kind::select, selected = section_at(at)});
      events.push_back({Event::Kind::seek, -1, at});
    }
  }
  /// Whether a press here would take hold of an edge.
  [[nodiscard]] bool on_edge(double x, double y) const { return edge_at(x, y, false).has_value(); }
  /// Whether a finger here can only mean the waveform, and not that the page should scroll: on an edge, or on the part
  /// below, which follows it at once.
  [[nodiscard]] bool grabs(double x, double y) const { return y >= bottom() || edge_at(x, y, true).has_value(); }

  // -- the ruler ----------------------------------------------------------------------------------------------------
  /// The time between two labels, so that they have room.
  [[nodiscard]] double tick() const {
    const double least = span() / width_ * 84 * scale_;
    if (least <= 1) {
      const double ten = std::pow(10, std::floor(std::log10(least)));
      for (const double m : {1.0, 2.0, 5.0})
        if (ten * m >= least * (1 - 1e-9)) return ten * m;
      return ten * 10;
    }
    for (const double s : {2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800})
      if (s >= least) return s;
    return std::ceil(least / 3600) * 3600;
  }

 private:
  enum class Drag : std::uint8_t { none, press, create, edge, pan, map, pinch, rest };
  struct Finger {
    int id = -1;
    double x = 0, y = 0;
  };
  struct Edge {
    int index;
    bool start;
  };
  static constexpr double landing = 0.2, safe = 0.9;  // parts of the width, where the marker lands and may go up to
  static constexpr double near = 2;  // seconds on the screen, below which the marker stays in the middle
  static constexpr double damping = 0.85, stiffness = 10.5;  // it swings over by less than a hundredth, in 0.6 seconds
  [[nodiscard]] bool heard() const { return goal_.from <= playhead && playhead <= goal_.to; }
  [[nodiscard]] Section fit(double from, double to) const {
    const double span = std::clamp(to - from, shortest_, duration_), start = std::clamp(from, 0.0, duration_ - span);
    return {start, start + span};
  }
  void settle() { from_ = goal_.from, to_ = goal_.to, zoom_ = shift_ = {}, moving_ = false; }
  /// Works out the view from where the springs are. They can swing over, but the view stays inside of the recording.
  void place() {
    const double size = goal_.to - goal_.from, now = size * std::exp(zoom_.off);
    const double from = goal_.from + around_ * (now - size) + shift_.off;
    const auto in = fit(from, from + now);
    from_ = in.from, to_ = in.to;
  }
  struct Spring {
    double off = 0, speed = 0;  // how far it is from its goal
    /// This is exact for any time, so it looks the same on every screen.
    void pass(double time) {
      const double slow = std::exp(-damping * stiffness * time), turn = stiffness * std::sqrt(1 - damping * damping);
      const double c = std::cos(turn * time), i = std::sin(turn * time) / turn, was = off;
      off = slow * (was * c + (speed + damping * stiffness * was) * i);
      speed = slow * (speed * c - (stiffness * stiffness * was + damping * stiffness * speed) * i);
    }
    [[nodiscard]] bool rests(double pixel) const { return std::abs(off) < pixel / 4 && std::abs(speed) < pixel * 8; }
  };
  [[nodiscard]] int count() const { return static_cast<int>(sections.size()); }
  void center(double x) {
    const double at = x / width_ * duration_;
    show(at - span() / 2, at + span() / 2);
  }
  /// The section goes to where the hand is.
  void reach() {
    const double at = seconds(std::clamp(hand_ + offset_, 0.0, width_));
    stretch(std::clamp(at, 0.0, duration_), Event::Kind::change);
  }
  void stretch(double at, Event::Kind kind) {
    // An edge can be moved over the other one. The section never becomes empty.
    const double least = std::min(duration_, std::max(span() / width_, 1e-4));
    Section s{std::min(at, fixed_), std::max(at, fixed_)};
    if (s.to - s.from < least) {
      s.to = std::min(duration_, s.from + least);
      s.from = s.to - least;
    }
    if (drag_ == Drag::create) made = s;
    else sections[static_cast<std::size_t>(held_)] = s;
    events.push_back({kind, drag_ == Drag::create ? count() : held_, s.from, s.to});
  }
  [[nodiscard]] std::optional<Edge> edge_at(double x, double y, bool touch) const {
    if (!editable || y < top() || y >= bottom()) return {};
    double best = (touch ? 18 : 6) * scale_;
    std::optional<Edge> found;
    const auto test = [&](int i) {
      const auto& s = sections[static_cast<std::size_t>(i)];
      for (const bool start : {true, false})
        if (const double far = std::abs(this->x(start ? s.from : s.to) - x); far < best) best = far, found = {i, start};
    };
    // The chosen section goes first, so its edges can be reached when another one lies on them.
    if (selected >= 0 && selected < count()) test(selected);
    if (!found)
      for (int i = 0; i < count(); ++i) test(i);
    return found;
  }
  /// The shortest section here, so one inside another can be chosen.
  [[nodiscard]] int section_at(double at) const {
    int found = -1;
    double length = std::numeric_limits<double>::infinity();
    for (int i = 0; i < count(); ++i) {
      const auto& s = sections[static_cast<std::size_t>(i)];
      if (s.from <= at && at <= s.to && s.to - s.from < length) found = i, length = s.to - s.from;
    }
    return found;
  }

  double duration_ = 1, shortest_ = 1e-3, from_ = 0, to_ = 1;
  Section goal_{0, 1};
  Spring zoom_, shift_;  // of the logarithm of the span, and of what is left of the way
  double around_ = 0;    // which point stays where it is while it zooms, as a part of the width, below 0
  bool moving_ = false;
  double quiet_ = 0;  // for so long the view stays where a hand has left it
  double width_ = 1, height_ = 1, scale_ = 1;
  std::array<Finger, 2> fingers_{};
  Drag drag_ = Drag::none;
  double start_ = 0, hand_ = 0, fixed_ = 0, offset_ = 0;
  int held_ = -1;
  Section before_;
  bool moved_ = false, away_ = false, gliding_ = false, playing_ = false;
};

}  // namespace annotate
