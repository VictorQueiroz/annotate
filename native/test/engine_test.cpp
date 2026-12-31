// Runs on the computer itself, with checks for memory errors and undefined behaviour.
#include <cstdio>
#include <cstdlib>
#include <format>
#include <random>
#include <source_location>
#include <string>

#include "rate.hpp"
#include "scene.hpp"
#include "sha256.hpp"

using namespace annotate;
namespace {
void check(bool ok, std::string_view what, std::source_location at = std::source_location::current()) {
  if (ok) return;
  std::fputs(std::format("line {}: {}\n", at.line(), what).c_str(), stderr);
  std::exit(1);
}
bool near(double a, double b, double by = 1e-6) { return std::abs(a - b) <= by; }

std::string hex(std::string_view text, std::size_t part) {
  Sha256 s;
  std::vector<std::uint8_t> bytes(text.begin(), text.end());
  for (std::span<const std::uint8_t> rest(bytes); !rest.empty();) {
    const auto now = rest.first(std::min(part, rest.size()));
    s.add(now);
    rest = rest.subspan(now.size());
  }
  std::string out;
  for (const auto b : s.finish()) out += std::format("{:02x}", b);
  return out;
}
void hashes() {
  check(hex("", 1) == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "empty");
  check(hex("abc", 1) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "abc");
  for (const std::size_t part : {1UZ, 7UZ, 63UZ, 64UZ, 65UZ, 4096UZ})
    check(hex(std::string(1'000'000, 'a'), part) == "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0",
          "a million");
}

std::vector<float> noise(std::size_t n, unsigned seed) {
  std::mt19937 random(seed);
  std::uniform_real_distribution<float> values(-1, 1);
  std::vector<float> out(n);
  for (auto& x : out) x = values(random);
  return out;
}
Peaks peaks_of(std::span<const float> all, std::size_t part) {
  Peaks p(all.size());
  for (auto rest = all; !rest.empty(); rest = rest.subspan(std::min(part, rest.size())))
    p.add(rest.first(std::min(part, rest.size())));
  p.finish();
  return p;
}
void pyramid() {
  std::mt19937 random(1);
  for (const std::size_t n : {0UZ, 1UZ, 63UZ, 64UZ, 65UZ, 256UZ, 257UZ, 1024UZ, 5000UZ, 65537UZ}) {
    const auto all = noise(n, static_cast<unsigned>(n));
    const auto p = peaks_of(all, 97);
    check(p.samples() == n, "all samples are counted");
    const std::size_t blocks = (n + Peaks::block - 1) / Peaks::block;
    for (int i = 0; i < 300 && blocks; ++i) {
      std::size_t a = random() % blocks, b = random() % blocks + 1;
      if (a >= b) continue;
      Range want;
      const auto from = a * Peaks::block;
      want.add(std::span(all).subspan(from, std::min(n, b * Peaks::block) - from));
      const auto got = p.blocks(a, b);
      check(got.low == want.low && got.high == want.high && got.count == want.count, std::format("{} {} {}", n, a, b));
      check(near(got.rms(), want.rms(), 1e-4), "power");
    }
  }
}

template <std::size_t N>
std::uint32_t rate_of(const char (&head)[N]) {
  return sample_rate({reinterpret_cast<const std::uint8_t*>(head), N - 1});
}
void rates() {
  check(rate_of("RIFF\0\0\0\0WAVELIST\4\0\0\0abcdfmt \x10\0\0\0\1\0\1\0\x40\x1f\0\0") == 8000, "wav");
  check(rate_of("fLaC\0\0\0\x22\x10\0\x10\0\0\0\0\0\0\0\x0a\xc4\x42") == 44100, "flac");
  check(rate_of("OggS\0\2..OpusHead\1\1") == 48000, "opus");
  check(rate_of("\0\0\0\x18"
                "ftypM4A mdhd\0\0\0\0\0\0\0\0\0\0\0\0\0\0\x5d\xc0") == 24000,
        "m4a");
  check(rate_of("\xff\xfb\x90\x64") == 44100, "mp3");
  check(rate_of("ID3\4\0\0\0\0\0\2ab\xff\xf3\x84\x64") == 24000, "mp3 with a head");
  check(rate_of("\xff\xf1\x50\x80") == 44100, "aac");
  check(rate_of("nothing") == 0 && rate_of("RIFF") == 0, "unknown");
}

struct Table {
  Timeline t;
  Table() {
    t.record(100, 0.001);
    t.resize(1000, 200, 1);
    t.editable = true;
  }
  /// Moves in steps, like a hand.
  void drag(double from, double to, double y = 100, bool touch = false) {
    t.down(1, from, y, touch);
    for (int i = 1; i <= 10; ++i) t.move(1, from + (to - from) * i / 10, y);
    t.up(1, false);
  }
  Event last() {
    check(!t.events.empty(), "something has to happen");
    const auto e = t.events.back();
    t.events.clear();
    return e;
  }
};
void hands() {
  using enum Event::Kind;
  Table a;
  a.drag(500, 200);
  auto e = a.last();
  check(e.kind == done && e.index == 0 && near(e.from, 20) && near(e.to, 50), "a section can be drawn to the left");
  check(!a.t.made, "the page owns the new section");
  a.t.sections = {{20, 50}, {30, 35}};

  a.t.down(1, 320, 100, false), a.t.up(1, false);
  check(a.t.selected == 1, "the shorter section is chosen");
  check(a.last().kind == seek, "a click moves the playhead");

  a.drag(302, 402);
  e = a.last();
  check(e.kind == done && e.index == 1 && near(e.from, 35) && near(e.to, 40), "an edge can pass the other one");
  a.t.sections[1] = {30, 30.05};
  a.drag(300, 300.4);
  check(a.last().index == 1 && a.t.sections[1].to > a.t.sections[1].from, "never empty");

  a.drag(900, 5000);
  e = a.last();
  check(near(e.to, 100), "it ends with the recording");

  // Two fingers: no section, and what is between them stays there.
  a.t.down(1, 400, 100, true), a.t.move(1, 440, 100), a.t.events.clear();
  a.t.down(2, 640, 100, true);
  check(a.last().kind == discard, "a pinch is not a section");
  a.t.move(2, 840, 100);
  check(near(a.t.span(), 50, 1e-6), "twice as far, half the time");
  a.t.up(1, false), a.t.move(2, 100, 100), a.t.up(2, false);
  check(a.t.events.empty() && near(a.t.span(), 50, 1e-6), "the last finger does nothing");

  a.t.show(40, 60);
  const double at = a.t.seconds(250);
  a.t.zoom(3, 250);
  check(near(a.t.seconds(250), at), "zoom keeps its place");
  a.t.zoom(1e9, 0);
  check(near(a.t.span(), 0.001), "there is a shortest view");
  a.t.zoom(1e-9, 0);
  check(near(a.t.from(), 0) && near(a.t.to(), 100), "and a longest");

  a.t.down(1, 100, 100, true), a.t.move(1, 200, 100), a.t.up(1, true);
  check(a.last().kind == discard, "a finger that scrolls the page draws nothing");
  a.t.editable = false;
  a.t.show(40, 60);
  a.drag(500, 400);
  check(near(a.t.from(), 42) && a.t.events.empty(), "without sections, a drag moves the view");
}

/// Who decides what is on the screen. The numbers are those at the head of timeline.hpp.
void owning() {
  Table a;
  auto& t = a.t;
  double now = 0;
  const auto wait = [&](double seconds) {  // paused
    for (double s = 0; s < seconds; s += 0.016) t.play(now, false), t.step(0.016);
  };
  const auto play = [&](double seconds) {
    for (double s = 0; s < seconds; s += 0.016) t.play(now += 0.016, true), t.step(0.016);
  };
  const auto place = [&](double at, bool playing) { t.placed(now = at, playing); };
  const auto part = [&] { return (now - t.from()) / t.span(); };

  // 4: the sound's view moves when the marker is about to leave, and not before.
  t.show(20, 30), place(27, true), play(1.9);
  check(near(t.from(), 20), "it waits as long as there is room");
  play(0.3);
  check(t.moving() && t.from() > 20 && t.from() < 26, "and is on its way, not there at once");
  play(1.2);
  check(!t.moving() && near(t.from(), 27, 0.1) && near(t.span(), 10), "the marker has room again");

  // 2 and 4: the person's stays, wherever the sound goes.
  t.pan(3000), t.looked();
  const double there = t.from();
  play(5);
  check(near(t.from(), there), "a view that was moved away stays");
  check(t.lost() == -1, "the marker is on the left");
  // 1: it is the sound's again once the marker is there.
  place(there - 0.2, true), t.show(there, there + 10), t.looked(), play(12);
  check(near(t.span(), 10) && part() > 0.1 && part() < 0.95, "it follows again once the marker has come there");
  t.pan(3000), t.looked(), place(now, true), play(1);
  check(near(part(), 0.3, 0.05), "and after Play");

  // 2: with the hand on the ruler, and on the whole recording below.
  t.show(40, 50), place(45, true);
  a.drag(900, 100, 5), play(1.5);
  check(near(t.from(), 48), "the ruler can be dragged away");
  a.drag(100, 800, 190), play(1.5);
  check(near(t.from(), 75), "and the part below");
  t.show(40, 50), place(47, true);
  t.down(1, 300, 100, false), t.move(1, 500, 100), play(4), t.move(1, 510, 100), t.up(1, false), t.events.clear();
  check(t.lost() == 1, "the marker left while a section was drawn");
  play(3);
  check(near(t.from(), 40), "the section stays on the screen");

  // 3: nothing moves under a hand, or just after.
  t.show(40, 50), place(45, true), t.down(1, 500, 5, false), play(5);
  check(near(t.from(), 40), "not under a hand");
  t.up(1, true), t.show(now - 9.5, now + 0.5), t.looked();
  const double left = t.from();
  play(0.9);
  check(near(t.from(), left), "not at once after it");
  play(1.5);
  check(t.from() > left + 5 && t.lost() == 0, "but then, because the marker was there");

  // 4: paused, it never moves by itself.
  t.show(40, 50), place(49.9, false), wait(3);
  check(near(t.from(), 40), "a marker that can be seen does not move it");
  // 1: a key can put the marker outside.
  place(50.4, false), wait(1);
  check(near(part(), 0.2, 1e-3), "a marker put to the right comes in from there");
  place(t.from() - 1, false), wait(1);
  check(near(part(), 0.8, 1e-3), "and from the left");
  place(0, false), wait(1);
  check(near(t.from(), 0) && near(t.span(), 10), "up to the beginning");

  // 4: very near, the marker stays in the middle.
  t.show(40, 41), place(40.1, true), play(0.3);
  check(near(t.from(), 40), "it goes to the middle first");
  play(1.5);
  check(near(part(), 0.5, 0.01) && near(t.span(), 1), "and stays there");
  for (int i = 0; i < 100; ++i) play(0.016), check(near(part(), 0.5, 0.01), "without falling back");
  place(80, true), play(1);
  check(near(part(), 0.5, 0.01), "also after a jump");
  t.closer(4), play(1);
  check(near(t.span(), 0.25) && near(part(), 0.5, 0.01), "a button that zooms does not lose it");
  place(99.5, true), play(0.5);
  check(near(t.to(), 100), "the end of the recording is the end of the view");
  place(50, true), play(1), wait(0.5);
  const double rest = t.from();
  wait(1);
  check(near(t.from(), rest) && !t.moving(), "it stands still when the sound does");

  // 5: like a spring, the same at any speed of the screen, and never out of the recording.
  const auto travel = [&](double tick) {
    t.show(10, 20), t.go(40, 50);
    for (double s = 0; s < 0.24 - 1e-9; s += tick) t.step(tick);
    return t.from();
  };
  check(near(travel(0.24), travel(0.01), 1e-6) && near(travel(0.24), travel(0.03), 1e-6),
        "the time between pictures does not matter");
  t.show(10, 20), t.go(40, 50);
  double was = t.from(), most = 0;
  int pictures = 0;
  for (; t.step(0.016) && pictures < 1000; ++pictures) most = std::max(most, std::abs(t.from() - was)), was = t.from();
  check(pictures > 20 && pictures < 80 && most < 5, std::format("{} pictures, {} at most", pictures, most));
  check(near(t.from(), 40, 1e-12) && near(t.to(), 50, 1e-12), "exactly there at last");
  t.show(10, 20), t.go(30, 40), t.step(0.1);
  const double before = t.from();
  t.go(0, 10), t.step(0.001);
  check(near(t.from(), before, 0.2), "it turns without a jolt");
  for (int i = 0; i < 200; ++i) t.step(0.016), check(t.from() >= 0 && t.to() <= 100, "inside of the recording");
  t.show(0, 100), t.go(30, 30.02), pictures = 0;
  while (t.step(0.016) && pictures < 1000) ++pictures;
  check(pictures < 90 && near(t.from(), 30, 1e-12), std::format("a deep zoom takes {} pictures", pictures));
  // What a button zooms around stays where it is all the way.
  t.show(40, 60), t.closer(8);
  while (t.step(0.016)) check(near(t.x(50), t.width() / 2, 1e-3), "the middle stays in the middle");
  t.show(1, 2), t.go(90, 91), t.step(0.001);
  check(t.from() > 80, "a long way is not run through");
  t.go(5, 15), t.step(0.05), t.down(1, 500, 5, false);
  const double held = t.from();
  t.step(0.1);
  check(near(t.from(), held), "a hand stops it");
  t.up(1, true);
  t.calm = true, t.go(60, 70);
  check(near(t.from(), 60) && !t.moving(), "it jumps for those who want no motion");
}

/// A section can be drawn further than the view.
void scrolling() {
  using enum Event::Kind;
  Table a;
  auto& t = a.t;
  const auto wait = [&](double seconds) {
    bool more = t.step(0);
    for (double s = 0; more && s < seconds; s += 0.016) more = t.step(0.016);
    return more;
  };
  const auto hold = [&](double from, double to) {
    t.down(1, from, 100, false), t.move(1, (from + to) / 2, 100), t.move(1, to, 100);
  };

  t.show(40, 50), hold(500, 990);
  check(wait(1), "it goes on");
  check(t.from() > 41 && near(t.span(), 10), "to the right");
  check(near(t.made->from, 45) && near(t.made->to, t.seconds(990)), "the section goes along");
  const double slow = t.from();
  t.move(1, 700, 100);
  check(!wait(1) && near(t.from(), slow), "it stops away from the side");
  t.move(1, 1100, 100), wait(1);
  check(t.from() - slow > slow - 40, "further out is faster");
  check(!wait(60) && near(t.to(), 100) && near(t.made->to, 100), "it ends with the recording");
  t.up(1, false);
  check(a.last().kind == done && !t.step(0.016), "and with the hand");

  t.show(40, 50), hold(500, -5), wait(60), t.up(1, false);
  auto e = a.last();
  check(near(t.from(), 0) && near(e.from, 0) && near(e.to, 45), "to the left");

  t.sections = {{42, 48}};
  t.show(40, 50), hold(802, 1000), wait(1);
  check(t.from() > 41 && t.sections[0].to > 51 && near(t.sections[0].from, 42), "an edge scrolls too");
  t.up(1, true);
  check(near(t.sections[0].to, 48), "and goes back when it is cancelled");
  t.sections.clear();

  for (const auto [from, to] : {std::pair{995.0, 600.0}, {5.0, 400.0}, {200.0, 800.0}, {995.0, 980.0}}) {
    t.show(40, 50), hold(from, to);
    check(!wait(1) && near(t.from(), 40), std::format("still from {} to {}", from, to));
    t.up(1, false);
  }
  t.show(40, 50), t.down(1, 995, 100, false), t.move(1, 996, 100);
  check(!wait(1), "a click does not scroll");
  t.up(1, false);

  // The sound does not take the view back.
  t.show(40, 50), t.playhead = 45, hold(500, 1000), wait(2), t.up(1, false);
  const double there = t.from();
  for (int i = 0; i < 200; ++i) t.play(45, true), t.step(0.016);
  check(there > 45 && near(t.from(), there), "it stays where it was drawn");
}

/// Compares every column with a plain walk over all samples.
void picture() {
  const std::size_t n = 400'000;
  const auto all = noise(n, 5);
  Recording r{1000, n, {}, 0};
  r.channels.push_back(peaks_of(all, 4096));
  r.loudest = 1;
  Scene scene;
  for (std::size_t i = 0; i < scene.colors.size(); ++i) scene.colors[i] = static_cast<std::uint32_t>(i);
  Timeline t;
  t.record(400, 0.016);
  t.resize(300, 252, 1);
  const auto read = [&](std::size_t, std::size_t from, std::span<float> to) {
    check(from + to.size() <= n, "never past the end");
    std::ranges::copy(std::span(all).subspan(from, to.size()), to.begin());
  };
  const auto waves = [&] {
    std::vector<Stroke> out;
    for (const auto& s : scene.strokes)
      if (s.color == static_cast<std::uint32_t>(Color::wave) && s.by <= t.bottom()) out.push_back(s);
    return out;
  };
  const double middle = (t.top() + t.bottom()) / 2, tall = (t.bottom() - t.top()) / 2 - 2;
  t.show(33.3, 133.7);
  scene.draw(t, r, read);
  const auto drawn = waves();
  check(drawn.size() == 300, std::format("{} columns", drawn.size()));
  const double each = 100.4 * 1000 / 300;
  for (std::size_t x = 1; x + 1 < drawn.size(); ++x) {
    const auto range = [&](double from, double to) {
      Range out;
      const auto a = static_cast<std::size_t>(std::ceil(33300 + from * each)),
                 b = static_cast<std::size_t>(33300 + to * each);
      out.add(std::span(all).subspan(a, b - a));
      return out;
    };
    // All that is in it can be seen, and nothing that is more than a column and a part away.
    const auto at = static_cast<double>(x);
    const Range in = range(at, at + 1), around = range(at - 6, at + 7);
    const double up = (middle - static_cast<double>(drawn[x].ay)) / tall,
                 low = (middle - static_cast<double>(drawn[x].by)) / tall;
    check(up >= in.high - 1e-3 && low <= in.low + 1e-3, std::format("column {} leaves nothing out", x));
    check(up <= around.high + 1e-3 && low >= around.low - 1e-3, std::format("column {} makes nothing up", x));
  }
  // Nothing flickers: when the view moves by a little, the picture changes by a little. That holds at each zoom, also
  // where another size of parts begins.
  for (const Look look : {Look::exact, Look::smooth}) {
    scene.look = look;
    std::vector<double> zooms;
    for (double zoom = 0.7; zoom < 390; zoom *= 1.19) zooms.push_back(zoom);
    // 300 columns of 4, 8, 16 … samples: there a size begins, for both looks. It starts just below.
    for (double zoom = 1.2; zoom < 390; zoom *= 2) zooms.push_back(zoom * 0.9999);
    for (const double zoom : zooms) {
      const double by = zoom / 300 / 50, from = 5;
      t.show(from, from + zoom), scene.draw(t, r, read);
      const auto was = waves();
      for (const auto [a, b] : {std::pair{by, by}, {-by, by}}) {
        t.show(from + a, from + zoom + b), scene.draw(t, r, read);
        const auto now = waves();
        check(now.size() == was.size() && !now.empty(), std::format("as many columns at {}", zoom));
        double most = 0;
        for (std::size_t x = 0; x < now.size(); ++x)
          most = std::max({most, std::abs(static_cast<double>(now[x].ay - was[x].ay)),
                           std::abs(static_cast<double>(now[x].by - was[x].by))});
        check(most < 0.05 * tall, std::format("{} seconds, look {}: {} pixels", zoom, static_cast<int>(look), most));
      }
    }
  }
  scene.look = Look::exact;

  // The waves of a tone that are too narrow to be seen make no pattern, at any zoom. Wide ones can be seen.
  for (const double pitch : {440.0, 880.0, 1318.5, 3000.0}) {
    std::vector<float> tone(96'000);
    for (std::size_t i = 0; i < tone.size(); ++i)
      tone[i] = static_cast<float>(std::sin(2 * std::numbers::pi * pitch * static_cast<double>(i) / 16'000));
    Recording sine{16'000, tone.size(), {}, 1};
    sine.channels.push_back(peaks_of(tone, 4096));
    t.record(6, 0.001);
    const auto comb = [&](double wide) {  // how far the tips go up and down when a wave has so many columns
      t.show(2, 2 + 300 / wide / pitch);
      scene.draw(t, sine, [&](std::size_t, std::size_t from, std::span<float> to) {
        std::ranges::copy(std::span(tone).subspan(from, to.size()), to.begin());
      });
      double low = 1e9, high = -1e9;
      for (const auto& s : waves()) low = std::min<double>(low, s.ay), high = std::max<double>(high, s.ay);
      return (high - low) / tall;
    };
    for (double wide = 0.3; wide < 4 && 16'000 / pitch / wide >= 2; wide *= 1.07)
      check(comb(wide) < 0.08, std::format("{} Hz, {} columns a wave: a comb of {}", pitch, wide, comb(wide)));
    if (pitch < 600) check(comb(12) > 0.5, "wide waves are there");
    // Silence beside a tone stays empty. The tone begins at two seconds, in the middle of the view.
    std::fill_n(tone.begin(), 32'000, 0.0F);
    sine.channels[0] = peaks_of(tone, 4096);
    t.show(1, 3);
    scene.draw(t, sine, [&](std::size_t, std::size_t from, std::span<float> to) {
      std::ranges::copy(std::span(tone).subspan(from, to.size()), to.begin());
    });
    for (const auto& s : scene.strokes)
      if (s.color == static_cast<std::uint32_t>(Color::loud) && s.by <= t.bottom())
        check(s.ax > 146, std::format("{} Hz: loudness in the silence at {}", pitch, s.ax));
  }
  t.record(400, 0.016);

  // One loud sample can be seen, however long the recording is.
  std::vector<float> quiet(3'000'000, 0);
  quiet[1'234'567] = 1;
  Recording q{1000, quiet.size(), {}, 1};
  q.channels.push_back(peaks_of(quiet, 1 << 16));
  t.record(3000, 0.016);
  scene.draw(t, q, [&](std::size_t, std::size_t from, std::span<float> to) {
    std::ranges::copy(std::span(quiet).subspan(from, to.size()), to.begin());
  });
  int found = 0;
  double most = 0;
  for (const auto& s : waves())
    if (s.by - s.ay > 2)
      ++found, most = std::max(most, static_cast<double>(s.by - s.ay)), check(near(s.ax, 123.9, 2), "at its place");
  check(found >= 1 && found <= 3 && near(most, tall, 1),
        std::format("a click has its height, {} columns and {} pixels", found, most));

  // From near, the samples themselves.
  t.show(10, 10.016);
  scene.draw(t, r, read);
  check(waves().empty(), "no columns");
  t.show(0, 0.016), scene.draw(t, r, read);
  t.show(2999.99, 3000), scene.draw(t, q, [&](std::size_t, std::size_t from, std::span<float> to) {
    check(from + to.size() <= quiet.size(), "never past the end");
  });
  Recording none;
  scene.draw(t, none, read);
}

/// Two engines share the work: one reads the samples, the other one draws.
void handing() {
  std::mt19937 random(3);
  auto all = noise(10'007, 9);
  all[17] = std::numeric_limits<float>::quiet_NaN();
  for (int i = 0; i < 300; ++i) {
    const std::size_t from = random() % all.size(), count = random() % (all.size() - from);
    Range fast, plain;
    fast.add(std::span<const float>(all).subspan(from, count));
    for (const float x : std::span(all).subspan(from, count)) plain.add(x);
    check(fast.low == plain.low && fast.high == plain.high && fast.count == plain.count,
          "eight at a time find the same");
    check(near(fast.power, plain.power, 1e-4 * (1 + plain.power)), "and the same power");
  }
  for (const std::size_t n : {0UZ, 1UZ, 63UZ, 64UZ, 65UZ, 4096UZ, 10'007UZ}) {
    const Peaks a = peaks_of(std::span<const float>(all).first(n), 1000);
    const auto b = Peaks::from(a.bytes(), n);
    check(b && b->samples() == n, std::format("{} samples", n));
    for (int i = 0; i < 50 && n; ++i) {
      const std::size_t from = random() % (n / 64 + 1), to = from + random() % 40;
      const auto x = a.blocks(from, to), y = b->blocks(from, to);
      check(x.low == y.low && x.high == y.high && x.count == y.count && x.power == y.power, "the same peaks");
    }
    check(!Peaks::from(a.bytes(), n + 64), "not those of another recording");
  }
}

std::vector<float> tones(std::initializer_list<std::pair<int, std::pair<double, double>>> notes, double seconds,
                         double rate) {
  std::vector<float> out(static_cast<std::size_t>(seconds * rate));
  for (const auto& [pitch, when] : notes)
    for (std::size_t i = 0; i < out.size(); ++i) {
      const double s = static_cast<double>(i) / rate - when.first, f = 440 * std::exp2((pitch - 69) / 12.0);
      if (s < 0 || s > when.second - when.first) continue;
      const double soft = std::min({1.0, s / 0.01, (when.second - when.first - s) / 0.01});
      for (int h = 1; h <= 6; ++h)
        out[i] += static_cast<float>(0.15 * soft / h * std::sin(2 * std::numbers::pi * f * h * s));
    }
  return out;
}
void listening() {
  const auto heard = [](const std::vector<float>& all, double rate) {
    std::string out;
    for (const auto& n : Notes(rate).find(all, 0, static_cast<double>(all.size()) / rate))
      out += std::format("{}@{:.1f}-{:.1f} ", n.pitch, n.from, n.to);
    return out;
  };
  for (const double rate : {48000.0, 44100.0, 16000.0, 8000.0}) {
    const std::array<Note, 3> want{{{0.5, 1.5, 57, 0}, {1.5, 2.5, 64, 0}, {2.5, 3.5, 45, 0}}};
    const auto all = tones({{57, {0.5, 1.5}}, {64, {1.5, 2.5}}, {45, {2.5, 3.5}}}, 4, rate);
    check(std::ranges::equal(Notes(rate).find(all, 0, 4), want,
                             [](const Note& a, const Note& b) {
                               return a.pitch == b.pitch && near(a.from, b.from, 0.12) && near(a.to, b.to, 0.12);
                             }),
          std::format("a melody at {}: {}", rate, heard(all, rate)));
  }
  const auto chord = heard(tones({{60, {0.5, 2.5}}, {64, {0.5, 2.5}}, {67, {0.5, 2.5}}}, 3, 44100), 44100);
  check(chord.contains("60@") && chord.contains("64@") && chord.contains("67@") && std::ranges::count(chord, '@') == 3,
        std::format("a chord: {}", chord));

  // Nothing at all, rather than something wrong.
  check(heard(noise(100'000, 4), 44100).empty(), "noise has no notes");
  check(heard(std::vector<float>(100'000), 44100).empty(), "nor has silence");
  check(heard({}, 44100).empty() && heard({0.5F}, 8000).empty(), "nor what is too short");
  std::vector<float> glide(200'000);
  double turn = 0;
  for (std::size_t i = 0; i < glide.size(); ++i) {
    const double s = static_cast<double>(i) / 44100;
    turn += 2 * std::numbers::pi * (180 + 60 * std::sin(5 * s)) / 44100;
    for (int h = 1; h <= 8; ++h) glide[i] += static_cast<float>(0.1 / h * std::sin(turn * h));
  }
  check(heard(glide, 44100).empty(), "nor has a voice that goes up and down");

  // Parts that were looked at one by one fit together.
  const auto all = tones({{57, {0.5, 7}}}, 8, 44100);
  Tune tune;
  Notes notes(44100);
  for (const double from : {4.0, 0.0}) {
    const auto a = static_cast<std::size_t>(std::max(0.0, from - 1) * 44100),
               b = std::min(all.size(), static_cast<std::size_t>((from + 5) * 44100));
    for (auto n : notes.find(std::span(all).subspan(a, b - a), from - static_cast<double>(a) / 44100, 4)) {
      n.from += from, n.to += from;
      tune.add(n);
    }
  }
  const auto one = tune.between(0, 8);
  check(one.size() == 1 && near(one[0].from, 0.5, 0.1) && near(one[0].to, 7, 0.1), "one long note");
  check(tune.between(3, 3.1).size() == 1 && tune.between(0, 0.2).empty(), "found wherever it sounds");
}

/// The other looks, the curve and the names of the notes.
void looks() {
  constexpr double rate = 8000;
  const auto all = tones({{57, {0, 10}}}, 10, rate);
  Recording r{rate, all.size(), {}, 0};
  r.channels.push_back(peaks_of(all, 4096));
  r.loudest = std::max(-r.channels[0].all().low, r.channels[0].all().high);
  int reads = 0;
  const auto read = [&](std::size_t, std::size_t from, std::span<float> to) {
    check(from + to.size() <= all.size(), "never past the end");
    std::ranges::copy(std::span(all).subspan(from, to.size()), to.begin()), ++reads;
  };
  Scene scene;
  for (std::size_t i = 0; i < scene.colors.size(); ++i) scene.colors[i] = 0x80000000U + static_cast<std::uint32_t>(i);
  Timeline t;
  t.record(10, 16 / rate);
  t.resize(600, 252, 2);
  const double middle = (t.top() + t.bottom()) / 2, tall = (t.bottom() - t.top()) / 2 - 4;
  const auto of = [&](std::uint32_t color) {
    std::vector<Stroke> out;
    for (const auto& s : scene.strokes)
      if (s.color == 0x80000000U + color && s.by <= t.bottom()) out.push_back(s);
    return out;
  };

  t.show(5, 5.01), scene.draw(t, r, read);
  const auto line = of(static_cast<std::uint32_t>(Color::loud));
  check(line.size() == 600, "a curve");
  double worst = 0, off = 0;
  for (std::size_t i = 1; i < 600; ++i)
    worst = std::max(worst, std::abs(static_cast<double>(line[i].ay) - static_cast<double>(line[i - 1].by)));
  check(near(worst, 0), "without gaps");
  for (std::size_t i = 0; i < 600; ++i) {
    // The middle of sample k stands for the time k / rate of the wave it was made from.
    const double s = t.seconds(static_cast<double>(line[i].bx)) - 0.5 / rate;
    double want = 0;
    for (int h = 1; h <= 6; ++h) want += 0.15 / h * std::sin(2 * std::numbers::pi * 220 * h * s);
    off = std::max(off,
                   std::abs(static_cast<double>(line[i].by) - (middle - want / static_cast<double>(r.loudest) * tall)));
  }
  check(off < 0.6, std::format("it is the sound itself, {} pixels off", off));

  for (const Look look : {Look::exact, Look::smooth, Look::bars})
    for (const auto [from, to] : {std::pair{0.0, 10.0}, {3.0, 5.0}, {3.0, 3.2}, {9.99, 10.0}, {0.0, 0.002}}) {
      scene.look = look, scene.changed();
      t.show(from, to), scene.draw(t, r, read);
      const auto wave = of(static_cast<std::uint32_t>(Color::wave)), loud = of(static_cast<std::uint32_t>(Color::loud));
      check(wave.size() + loud.size() > 30,
            std::format("look {} shows something from {} to {}", static_cast<int>(look), from, to));
      for (const auto& s : wave) check(s.ay >= middle - tall - 1 && s.by <= middle + tall + 1, "it stays in its place");
    }
  // While the view moves, a bar stays the bar it is.
  scene.look = Look::bars, scene.changed();
  t.show(3, 5), scene.draw(t, r, read);
  const auto before = of(static_cast<std::uint32_t>(Color::wave));
  t.show(3 + 30 * 2 / 600.0, 5 + 30 * 2 / 600.0), scene.draw(t, r, read);
  const auto after = of(static_cast<std::uint32_t>(Color::wave));
  int same = 0;
  for (const auto& a : before)
    for (const auto& b : after)
      if (near(static_cast<double>(a.ax) - 30, static_cast<double>(b.ax), 1e-2) &&
          near(static_cast<double>(a.ay), static_cast<double>(b.ay), 1e-2))
        ++same;
  check(same > 25, std::format("{} bars", same));

  // Only the marker moves: nothing is read or worked out again.
  scene.look = Look::exact, scene.changed();
  t.show(3, 5), scene.draw(t, r, read);
  const auto was = scene.strokes.size();
  const int so_far = reads;
  t.playhead = 4, scene.draw(t, r, read);
  check(reads == so_far && scene.strokes.size() == was + 1, "the waveform is kept");

  const auto tone = [&](int pitch) {
    return of(static_cast<std::uint32_t>(Color::note) + static_cast<std::uint32_t>(pitch - Notes::lowest));
  };
  // The colours have to be opaque here, because a section is a faded one.
  for (auto i = static_cast<std::size_t>(Color::note); i < scene.colors.size(); ++i) scene.colors[i] |= 0xFF000000U;
  const auto bands = [&](int pitch) {
    std::vector<Stroke> out;
    for (const auto& s : scene.strokes)
      if ((s.color & 0xFFFFFFU) ==
              static_cast<std::uint32_t>(Color::note) + static_cast<std::uint32_t>(pitch - Notes::lowest) &&
          s.width > 10)
        out.push_back(s);
    return out;
  };
  scene.tune.add({3.5, 4.5, 57, 0.5F}), scene.tune.add({3.51, 4.5, 60, 0.2F}), scene.tune.add({9, 9.5, 62, 1}),
      scene.changed();
  scene.draw(t, r, read);
  check(scene.labels.size() == 2 && bands(60).size() == 1 && bands(57).size() == 1 && bands(62).empty(),
        "a section for each note on the screen");
  check(bands(60)[0].ay < bands(57)[0].ay && near(bands(57)[0].ax, 150) && near(bands(57)[0].bx, 448),
        "a chord has the highest on top");
  check(near(bands(57)[0].width + bands(60)[0].width, t.bottom() - t.top(), 3), "and shares the height");
  // The name stays with the part that can be seen, and goes with the end.
  const auto label = [&](int pitch) {
    for (const auto& l : scene.labels)
      if (l.pitch == pitch) return l.x;
    return 1e9;
  };
  check(near(label(57), 150), "where it begins");
  t.show(4, 6), scene.draw(t, r, read), check(near(label(57), 0), "at the side of the view");
  t.show(4.4, 6.4), scene.draw(t, r, read), check(near(label(57), 28 - 52), "out with the end of the note");
  t.show(0, 10), scene.draw(t, r, read), check(label(57) < 1e9 && label(62) == 1e9, "only where there is room");
  // A melody whose notes ring into each other is no chord.
  scene.tune.clear();
  scene.tune.add({1, 2.1, 60, 1}), scene.tune.add({2, 3.1, 62, 1}), scene.tune.add({3, 4, 64, 1});
  for (const auto& n : scene.tune.between(0, 10)) check(n.rows == 1, "one after the other");
  scene.notes = false, scene.changed(), t.show(0, 5), scene.draw(t, r, read);
  check(scene.labels.empty() && bands(60).empty() && tone(60).empty(), "or not at all");

  // Bars become one by and by when the view goes away, and none jumps.
  scene.look = Look::bars, scene.changed();
  const double turn =
      std::exp2(8) / 8 * 600 / rate;  // the span where 256 samples are 8 pixels, and a bar twice as long begins
  const auto solid = [&](double span) {
    t.show(3, 3 + span), scene.draw(t, r, read);
    std::vector<Stroke> out;
    for (const auto& s : scene.strokes)
      if (s.color == 0x80000000U + static_cast<std::uint32_t>(Color::wave) && s.by <= t.bottom() && s.width < -2)
        out.push_back(s);
    return out;
  };
  const auto one = solid(turn * 0.99999), two = solid(turn * 1.00001);
  check(!one.empty() && one.size() == two.size(), std::format("{} bars become {}", one.size(), two.size()));
  for (std::size_t i = 0; i < std::min(one.size(), two.size()); ++i)
    check(near(one[i].ax, two[i].ax, 0.1) && near(one[i].ay, two[i].ay, 0.5) && near(one[i].width, two[i].width, 0.1),
          std::format("bar {}", i));
}
}  // namespace

int main() {
  hashes();
  pyramid();
  rates();
  hands();
  owning();
  scrolling();
  picture();
  handing();
  listening();
  looks();
  std::puts("ok");
}
