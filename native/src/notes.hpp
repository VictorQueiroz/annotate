// Says which musical notes sound in a part of a recording, or none. It is made to rather say nothing than something
// wrong: speech, noise and percussion have no notes. It needs no more of the recording than the part it is asked about.
//
// Two windows look at each moment. The long one tells near tones apart, the short one tells when they begin and end. A
// tone has to be in both. Then the note that explains the most of the tones is taken, its overtones go with it, and
// what is left is looked at again. At last only notes stay that hold their pitch for a while.
#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <complex>
#include <cstddef>
#include <cstdint>
#include <numbers>
#include <span>
#include <vector>

namespace annotate {

struct Note {
  double from = 0, to = 0;  // seconds from the start of the part
  int pitch = 0;            // as MIDI counts: 69 is A4
  float strength = 0;       // how loud it is, 0 to 1
};

class Notes {
 public:
  static constexpr int lowest = 28, highest = 96;  // E1 to C7
  /// So much has to be known before and after a part, in seconds.
  static constexpr double around = 1;

  explicit Notes(double rate) : each_(std::max(1, static_cast<int>(std::lround(rate / 12'000)))), rate_(rate / each_) {
    for (std::size_t i = 0; i < size; ++i) {
      const double turn = 2 * std::numbers::pi * static_cast<double>(i) / size;
      if (i < size / 2) turns_[i] = {static_cast<float>(std::cos(turn)), static_cast<float>(-std::sin(turn))};
      long_[i] = static_cast<float>((0.5 - 0.5 * std::cos(turn)) * 4 / size);
      const std::size_t at = i - size / 4;
      if (i >= size / 4 && i < 3 * size / 4)
        short_[i] = static_cast<float>((0.5 - 0.5 * std::cos(4 * std::numbers::pi * static_cast<double>(at) / size)) *
                                       8 / size);
    }
    // Keeps what is above half of the lower rate from coming back as something else.
    const int half = 8 * each_;
    double sum = 0;
    for (int i = -half; i <= half; ++i) {
      const double x = static_cast<double>(i) / each_ * 0.9, turn = std::numbers::pi * i / (half + 1);
      taps_.push_back(static_cast<float>((i ? std::sin(std::numbers::pi * x) / (std::numbers::pi * x) : 1) *
                                         (0.42 + 0.5 * std::cos(turn) + 0.08 * std::cos(2 * turn))));
      sum += static_cast<double>(taps_.back());
    }
    for (auto& v : taps_) v = static_cast<float>(static_cast<double>(v) / sum);
  }

  /// `samples` begin `before` seconds ahead of the part, which is `length` seconds long. Notes that go on past the part
  /// end at its end.
  const std::vector<Note>& find(std::span<const float> samples, double before, double length) {
    slow_down(samples);
    const auto frames = static_cast<int>(static_cast<double>(low_.size()) / hop) + 1;
    all_.assign(static_cast<std::size_t>(frames), {});
    for (int i = 0; i < frames; ++i) look(i * hop, all_[static_cast<std::size_t>(i)]);
    follow(before, length);
    return found_;
  }

 private:
  static constexpr std::size_t size = 4096;
  static constexpr int hop = 384, partials = 10, voices = 5;
  struct Tone {
    float pitch, loud;  // the pitch in semitones, not rounded
  };
  struct Held {
    int begin, last, pitch;
    float loud;
  };
  struct Voice {
    float pitch = 0, loud = 0;
  };
  struct Moment : std::array<Voice, voices> {
    float loudest = 0;  // of all that sounds, tone or not
  };

  void slow_down(std::span<const float> in) {
    low_.resize(in.size() / static_cast<std::size_t>(each_));
    const auto half = static_cast<std::ptrdiff_t>(taps_.size() / 2), end = static_cast<std::ptrdiff_t>(in.size());
    for (std::size_t i = 0; i < low_.size(); ++i) {
      const auto middle = static_cast<std::ptrdiff_t>(i) * each_;
      const auto a = std::max<std::ptrdiff_t>(0, middle - half), b = std::min(end, middle + half + 1);
      float sum = 0;
      for (auto j = a; j < b; ++j)
        sum += in[static_cast<std::size_t>(j)] * taps_[static_cast<std::size_t>(j - middle + half)];
      low_[i] = sum == sum ? sum : 0;
    }
  }
  void transform() {
    for (std::size_t i = 1, j = 0; i < size; ++i) {
      std::size_t bit = size >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) std::swap(wave_[i], wave_[j]);
    }
    for (std::size_t n = 2; n <= size; n <<= 1)
      for (std::size_t at = 0; at < size; at += n)
        for (std::size_t k = 0; k < n / 2; ++k) {
          const auto w = turns_[k * (size / n)], b = wave_[at + k + n / 2], a = wave_[at + k];
          const std::complex<float> t{w.real() * b.real() - w.imag() * b.imag(),
                                      w.real() * b.imag() + w.imag() * b.real()};
          wave_[at + k] = a + t;
          wave_[at + k + n / 2] = a - t;
        }
  }
  void look(int middle, Moment& out) {
    // Both windows go through one transform, as the two halves of a complex number.
    for (std::size_t i = 0; i < size; ++i) {
      const auto at = middle + static_cast<int>(i) - static_cast<int>(size / 2);
      const float v = at < 0 || at >= static_cast<int>(low_.size()) ? 0 : low_[static_cast<std::size_t>(at)];
      wave_[i] = {v * long_[i], v * short_[i]};
    }
    transform();
    for (std::size_t i = 1; i < size / 2; ++i) {
      const auto a = wave_[i], b = std::conj(wave_[size - i]);
      far_[i] = std::hypot(a.real() + b.real(), a.imag() + b.imag()) / 2;
      near_[i] = std::hypot(a.real() - b.real(), a.imag() - b.imag()) / 2;
    }
    far_[0] = near_[0] = 0;

    // What is usual around each place. A tone stands far above it.
    constexpr std::size_t block = 64;
    std::array<float, size / 2 / block> usual;
    for (std::size_t b = 0; b < usual.size(); ++b) {
      std::array<float, block> part;
      std::ranges::copy_n(far_.begin() + static_cast<std::ptrdiff_t>(b * block), block, part.begin());
      std::ranges::nth_element(part, part.begin() + block / 2);
      usual[b] = part[block / 2];
    }
    const float loudest = std::ranges::max(far_);
    tones_.clear();
    out.loudest = loudest;
    if (loudest < 2e-4F) return;
    for (std::size_t i = 6; i + 1 < size / 2; ++i) {
      const float a = far_[i - 1], b = far_[i], c = far_[i + 1], loud = std::min(b, near_[i]);
      if (b <= a || b < c || loud < loudest * 0.012F || loud < 5 * usual[i / block]) continue;
      const float la = std::log(a + 1e-12F), lb = std::log(b), lc = std::log(c + 1e-12F);
      const double place = static_cast<double>(i) + static_cast<double>(0.5F * (la - lc) / (la - 2 * lb + lc));
      tones_.push_back({static_cast<float>(69 + 12 * std::log2(place * rate_ / size / 440)), loud});
    }
    choose(out);
  }
  void choose(Moment& out) {
    float first = 0;
    for (auto& voice : out) {
      float best = 0;
      Voice chosen;
      for (const auto& t : tones_) {
        if (t.loud <= 0 || t.pitch < lowest - 0.5F || t.pitch > highest + 0.5F) continue;
        float sum = 0, most = 0;
        int seen = 0;
        for (int h = 1; h <= partials; ++h)
          if (const auto* p = partial(t.pitch, h))
            sum += std::sqrt(p->loud) * weight(h), most = std::max(most, p->loud), ++seen;
        // The lowest tone of a note is a real part of it.
        if (t.loud < most * 0.12F) continue;
        if (seen < 2 && t.pitch < 60) continue;
        if (sum > best) best = sum, chosen = {t.pitch, t.loud};
      }
      if (best <= 0 || best < first * 0.42F) return;
      if (first == 0) first = best;
      voice = chosen;
      // Its overtones get weaker as they go up. What is louder than that belongs to another note as well.
      float expected = chosen.loud;
      for (int h = 1; h <= partials; ++h)
        if (auto* p = partial(chosen.pitch, h)) {
          expected =
              h == 1 ? p->loud : std::min(p->loud, std::max(expected, chosen.loud / static_cast<float>(h)) * 1.6F);
          p->loud = p->loud > expected * 1.5F ? p->loud - expected : 0;
        }
    }
  }
  static float weight(int h) { return 1 / std::sqrt(static_cast<float>(h)); }
  Tone* partial(float pitch, int h) {
    static const auto up = [] {
      std::array<float, partials + 1> all{};
      for (int i = 1; i <= partials; ++i) all[static_cast<std::size_t>(i)] = 12 * std::log2(static_cast<float>(i));
      return all;
    }();
    const float want = pitch + up[static_cast<std::size_t>(h)], room = 0.28F + 0.02F * static_cast<float>(h);
    Tone* best = nullptr;
    for (auto t = std::ranges::lower_bound(tones_, want - room, {}, &Tone::pitch);
         t != tones_.end() && t->pitch <= want + room; ++t)
      if (t->loud > 0 && (!best || std::abs(t->pitch - want) < std::abs(best->pitch - want))) best = &*t;
    return best;
  }
  /// Joins moments into notes.
  void follow(double before, double length) {
    found_.clear(), held_.clear();
    calm_.assign(all_.size(), false);
    const double step = hop / rate_;
    const auto frames = static_cast<int>(all_.size());
    for (int p = lowest; p <= highest; ++p) {
      int begin = -1, last = -1, count = 0;
      double sum = 0, squares = 0;
      float loud = 0;
      const auto end = [&] {
        if (begin >= 0) {
          const double mean = sum / count, spread = std::sqrt(std::max(0.0, squares / count - mean * mean));
          if (count >= shortest && spread < wobbly && count > (last - begin + 1) * 0.7) {
            held_.push_back({begin, last, p, loud});
            // The pitch can bend as a string is struck, and then it stands still. A voice glides all the time.
            std::ranges::nth_element(pitches_, pitches_.begin() + count / 2);
            const float middle = pitches_[static_cast<std::size_t>(count / 2)];
            const auto still = std::ranges::count_if(pitches_, [&](float v) { return std::abs(v - middle) < steady; });
            if (count >= shortest + 2 && static_cast<double>(still) >= count * 0.7)
              for (int i = begin; i <= last; ++i) calm_[static_cast<std::size_t>(i)] = true;
          }
        }
        begin = -1, count = 0, sum = squares = 0, loud = 0, pitches_.clear();
      };
      for (int i = 0; i < frames; ++i) {
        for (const auto& v : all_[static_cast<std::size_t>(i)]) {
          if (v.loud <= 0 || std::abs(v.pitch - static_cast<float>(p)) > 0.5F) continue;
          if (begin < 0) begin = i;
          last = i, ++count;
          pitches_.push_back(v.pitch);
          sum += static_cast<double>(v.pitch), squares += static_cast<double>(v.pitch * v.pitch);
          loud = std::max(loud, v.loud);
          break;
        }
        if (begin >= 0 && i - last > 1) end();
      }
      end();
    }
    // A voice that speaks holds its pitch for a moment, too, but not most of the time. Music does.
    const int near = static_cast<int>(around / step);
    for (const auto& h : held_) {
      const double from = h.begin * step - before, to = h.last * step - before;
      if (to <= 0 || from >= length) continue;
      int tones = 0, calm = 0;
      for (int i = std::max(0, h.begin - near); i < std::min(frames, h.last + near); ++i)
        if (const auto at = static_cast<std::size_t>(i); all_[at][0].loud > 0 || all_[at].loudest > h.loud * 0.25F)
          ++tones, calm += calm_[at];
      if (calm >= tones * 0.75)
        found_.push_back({std::max(from, 0.0), std::min(to, length), h.pitch, std::min(1.0F, h.loud)});
    }
    std::ranges::sort(
        found_, [](const Note& a, const Note& b) { return a.from != b.from ? a.from < b.from : a.pitch < b.pitch; });
  }
  static constexpr int shortest = 4;
  static constexpr float steady = 0.10F;  // in semitones
  static constexpr double wobbly = 0.16;

  int each_;
  double rate_;
  std::vector<float> taps_, low_;
  std::array<float, size> long_{}, short_{};
  std::array<std::complex<float>, size / 2> turns_;
  std::array<std::complex<float>, size> wave_;
  std::array<float, size / 2> far_{}, near_{};
  std::vector<Tone> tones_;
  std::vector<Moment> all_;
  std::vector<Held> held_;
  std::vector<bool> calm_;
  std::vector<float> pitches_;
  std::vector<Note> found_;
};

}  // namespace annotate
