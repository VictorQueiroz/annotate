// The sample rate of an audio file, from its head. A browser converts what it decodes to a rate that it was told, so
// it has to be told the file's own, or the samples on the screen would not be those in the file.
#pragma once
#include <algorithm>
#include <array>
#include <cstdint>
#include <span>
#include <string_view>

namespace annotate {

class Bytes {
 public:
  explicit constexpr Bytes(std::span<const std::uint8_t> data) : data_(data) {}
  [[nodiscard]] constexpr std::uint32_t at(std::size_t i) const { return i < data_.size() ? data_[i] : 0; }
  [[nodiscard]] constexpr std::uint32_t big(std::size_t i) const {
    return at(i) << 24 | at(i + 1) << 16 | at(i + 2) << 8 | at(i + 3);
  }
  [[nodiscard]] constexpr std::uint32_t little(std::size_t i) const {
    return at(i) | at(i + 1) << 8 | at(i + 2) << 16 | at(i + 3) << 24;
  }
  [[nodiscard]] constexpr bool is(std::size_t i, std::string_view word) const {
    for (std::size_t n = 0; n < word.size(); ++n)
      if (at(i + n) != static_cast<std::uint8_t>(word[n])) return false;
    return true;
  }
  [[nodiscard]] constexpr std::size_t find(std::string_view word, std::size_t from = 0) const {
    for (; from + word.size() <= data_.size(); ++from)
      if (is(from, word)) return from;
    return data_.size();
  }
  [[nodiscard]] constexpr std::size_t size() const { return data_.size(); }

 private:
  std::span<const std::uint8_t> data_;
};

/// Returns 0 when the rate is not in this part of the file. An MP4 can have it at its end.
[[nodiscard]] constexpr std::uint32_t sample_rate(std::span<const std::uint8_t> part) {
  const Bytes b(part);
  constexpr std::array<std::uint32_t, 13> aac{96000, 88200, 64000, 48000, 44100, 32000, 24000,
                                              22050, 16000, 12000, 11025, 8000,  7350};
  if (b.is(0, "RIFF") && b.is(8, "WAVE")) {
    for (std::size_t i = 12; i + 8 <= b.size(); i += 8 + b.little(i + 4) + b.little(i + 4) % 2)
      if (b.is(i, "fmt ")) return b.little(i + 12);
    return 0;
  }
  if (b.is(0, "fLaC")) return b.big(18) >> 12;
  if (b.is(0, "OggS")) {
    if (const auto i = b.find("\x01vorbis"); i < b.size()) return b.little(i + 12);
    return b.find("OpusHead") < b.size() ? 48000 : 0;
  }
  if (const auto i = b.find("mdhd"); i < b.size() && (b.is(4, "ftyp") || !b.is(0, "ID3")))
    return b.big(i + (b.at(i + 4) == 1 ? 24 : 16));
  std::size_t i = 0;
  if (b.is(0, "ID3")) i = 10 + (b.at(6) << 21 | b.at(7) << 14 | b.at(8) << 7 | b.at(9));
  if (b.at(i) != 0xff || (b.at(i + 1) & 0xe0) != 0xe0) return 0;
  const auto version = b.at(i + 1) >> 3 & 3, layer = b.at(i + 1) >> 1 & 3;
  if (layer == 0) {
    const auto n = b.at(i + 2) >> 2 & 15;
    return n < aac.size() ? aac[n] : 0;
  }
  constexpr std::array<std::uint32_t, 4> mp3{44100, 48000, 32000, 0};
  const auto rate = mp3[b.at(i + 2) >> 2 & 3];
  return version == 3 ? rate : version == 2 ? rate / 2 : version == 0 ? rate / 4 : 0;
}

}  // namespace annotate
