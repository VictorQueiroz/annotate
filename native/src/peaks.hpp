// The lowest, the highest and the mean power of any part of a recording, without reading all of its samples.
#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstring>
#include <limits>
#include <optional>
#include <span>
#include <vector>

namespace annotate {

struct Range {
  float low = std::numeric_limits<float>::infinity();
  float high = -std::numeric_limits<float>::infinity();
  double power = 0;  // the sum of the squares
  std::size_t count = 0;

  constexpr void add(float x) {
    if (x != x) x = 0;  // a damaged file can hold "not a number"
    low = std::min(low, x);
    high = std::max(high, x);
    power += static_cast<double>(x) * x;
    ++count;
  }
  constexpr void add(const Range& r) {
    low = std::min(low, r.low);
    high = std::max(high, r.high);
    power += r.power;
    count += r.count;
  }
  void add(std::span<const float> samples) {
    // Eight at a time, in a shape that the compiler turns into vector instructions.
    constexpr std::size_t lanes = 8, most = 4096;
    while (samples.size() >= lanes) {
      const auto part = samples.first(std::min(samples.size() / lanes * lanes, most));
      std::array<float, lanes> l, h, p{};
      l.fill(low), h.fill(high);
      for (std::size_t i = 0; i < part.size(); i += lanes)
        for (std::size_t k = 0; k < lanes; ++k) {
          const float raw = part[i + k], x = raw == raw ? raw : 0;
          l[k] = x < l[k] ? x : l[k];
          h[k] = h[k] < x ? x : h[k];
          p[k] += x * x;
        }
      for (std::size_t k = 0; k < lanes; ++k)
        low = std::min(low, l[k]), high = std::max(high, h[k]), power += static_cast<double>(p[k]);
      count += part.size();
      samples = samples.subspan(part.size());
    }
    for (const float x : samples) add(x);
  }
  [[nodiscard]] float rms() const {
    return count ? static_cast<float>(std::sqrt(power / static_cast<double>(count))) : 0;
  }
};

/// A pyramid over the samples of one channel. Its lowest level has a block for every 64 samples, and each level above
/// has one for every four below.
class Peaks {
 public:
  static constexpr std::size_t block = 64, fan = 4;

  explicit Peaks(std::size_t samples = 0) {
    std::size_t blocks = (samples + block - 1) / block;
    if (!blocks) return;
    levels_.emplace_back().reserve(blocks);
  }
  /// Takes in the next samples. They can come in parts of any size.
  void add(std::span<const float> samples) {
    if (levels_.empty()) levels_.emplace_back();
    while (!samples.empty()) {
      const auto part = samples.first(std::min(samples.size(), block - open_.count));
      open_.add(part);
      samples = samples.subspan(part.size());
      if (open_.count == block) close();
    }
  }
  /// Has to be called once, after the last samples.
  void finish() {
    if (open_.count) close();
    build();
  }
  /// The lowest level as bytes. One engine can read the samples and another one draw them.
  [[nodiscard]] std::span<const std::byte> bytes() const {
    return levels_.empty() ? std::span<const std::byte>{} : std::as_bytes(std::span(levels_[0]));
  }
  /// The same from `bytes()` of another one, which had this many samples. Nothing when they do not belong together.
  [[nodiscard]] static std::optional<Peaks> from(std::span<const std::byte> bytes, std::size_t samples) {
    const std::size_t blocks = (samples + block - 1) / block;
    if (bytes.size() != blocks * sizeof(Kept)) return {};
    Peaks out;
    if (!blocks) return out;
    out.levels_.emplace_back(blocks);
    std::memcpy(out.levels_[0].data(), bytes.data(), bytes.size());
    out.last_ = samples - (blocks - 1) * block;
    out.build();
    return out;
  }
  [[nodiscard]] std::size_t samples() const { return samples_; }

  /// The blocks from `from` up to `to`, without the one at `to`.
  [[nodiscard]] Range blocks(std::size_t from, std::size_t to) const {
    Range out;
    if (levels_.empty()) return out;
    to = std::min(to, levels_[0].size());
    if (from >= to) return out;
    const std::size_t end = std::min(to * block, samples_);
    const std::size_t count = end - from * block;
    std::size_t level = 0;
    // Goes up while whole groups fit, and takes the blocks that stick out at both sides.
    while (from < to) {
      const auto& now = levels_[level];
      const bool top = level + 1 == levels_.size();
      while (from < to && (top || from % fan)) take(out, now[from++]);
      while (from < to && to % fan) {
        // The last group can be a part of a group, and is whole all the same.
        if (to == now.size()) break;
        take(out, now[--to]);
      }
      if (from == to) break;
      from /= fan;
      to = (to + fan - 1) / fan;
      ++level;
    }
    out.count = count;
    return out;
  }
  [[nodiscard]] Range all() const { return levels_.empty() ? Range{} : blocks(0, levels_[0].size()); }

 private:
  void build() {
    while (!levels_.empty() && levels_.back().size() > fan) {
      const auto& below = levels_.back();
      std::vector<Kept> above((below.size() + fan - 1) / fan);
      for (std::size_t i = 0; i < below.size(); ++i) {
        auto& a = above[i / fan];
        if (i % fan == 0) a = {below[i].low, below[i].high, 0};
        a.low = std::min(a.low, below[i].low);
        a.high = std::max(a.high, below[i].high);
        a.power += below[i].power;
      }
      levels_.push_back(std::move(above));
    }
    samples_ = 0;
    if (!levels_.empty()) samples_ = last_ ? (levels_[0].size() - 1) * block + last_ : 0;
  }
  struct Kept {
    float low, high, power;
  };
  static void take(Range& out, const Kept& k) {
    out.low = std::min(out.low, k.low);
    out.high = std::max(out.high, k.high);
    out.power += k.power;
  }
  void close() {
    levels_[0].push_back({open_.low, open_.high, static_cast<float>(open_.power)});
    last_ = open_.count;
    open_ = {};
  }
  std::vector<std::vector<Kept>> levels_;
  Range open_;
  std::size_t last_ = 0, samples_ = 0;
};

}  // namespace annotate
