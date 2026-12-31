// One document per reactor. Build a direct index into fixed-width display cells
// once, so even a horizontal jump into a minified line needs no prefix scan.
#include <ft2build.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <cstdint>
#include <vector>
#include FT_FREETYPE_H
#include "reactor.hpp"
#define EXPORT(name) __attribute__((export_name(name))) extern "C"
namespace {
using Byte = unsigned char;
using Pixel = std::uint32_t;
std::vector<Byte> font, input;
std::vector<unsigned> cells, starts;
std::vector<Pixel> pixels;
unsigned longest;
FT_Library library;
FT_Face face;
struct Glyph {
  unsigned code = 0, width = 0, height = 0;
  int x = 0, y = 0;
  std::vector<Byte> mask;
};
std::array<Glyph, 2048> cache;
constexpr int cell = 16, height = 48;
void paint(unsigned code, int x, int width, Pixel ink) {
  if (code <= 32) return;
  auto& g = cache[code % cache.size()];
  if (g.code != code) {
    if (FT_Load_Char(face, code, FT_LOAD_RENDER | FT_LOAD_NO_HINTING)) return;
    auto slot = face->glyph;
    auto& b = slot->bitmap;
    g.code = code;
    g.x = slot->bitmap_left;
    g.y = 34 - slot->bitmap_top;
    g.width = b.width;
    g.height = b.rows;
    g.mask.resize(b.width * b.rows);
    for (unsigned i = 0; i < b.rows; ++i)
      std::copy_n(b.buffer + i * static_cast<unsigned>(b.pitch), b.width, g.mask.data() + i * b.width);
  }
  for (unsigned i = 0; i < g.height; ++i) {
    int y = g.y + static_cast<int>(i);
    if (y < 0 || y >= height) continue;
    for (unsigned j = 0; j < g.width; ++j) {
      int col = x + g.x + static_cast<int>(j);
      if (col < 0 || col >= width) continue;
      unsigned a = g.mask[i * g.width + j];
      auto& p = pixels[static_cast<unsigned>(y * width + col)];
      auto mix = [&](unsigned mask) { return ((((ink & mask) * a + (p & mask) * (256 - a)) >> 8) & mask); };
      p = 0xff000000 | mix(0xff00ff) | mix(0xff00);
    }
  }
}
}  // namespace
EXPORT("reserve") Byte* reserve_input(unsigned n, bool is_font) {
  auto& v = is_font ? font : input;
  v.resize(n);
  return v.data();
}
EXPORT("open") unsigned open_patch() {
  if (FT_Init_FreeType(&library) ||
      FT_New_Memory_Face(library, font.data(), static_cast<long>(font.size()), 0, &face) ||
      FT_Set_Pixel_Sizes(face, 0, 26))
    return 0;
  starts.push_back(0);
  cells.reserve(input.size());
  auto end = [] {
    auto n = static_cast<unsigned>(cells.size());
    longest = std::max(longest, n - starts.back());
    starts.push_back(n);
  };
  for (unsigned i = 0; i < input.size();) {
    unsigned c = input[i++];
    if (c == '\n') {
      end();
      continue;
    }
    if (c == '\r' && i < input.size() && input[i] == '\n') continue;
    if (c == '\t') {
      cells.insert(cells.end(), 4 - (cells.size() - starts.back()) % 4, 32);
      continue;
    }
    if (c >= 128) {
      unsigned count = c < 194 || c > 244 ? 0 : c < 224 ? 1 : c < 240 ? 2 : 3;
      c = count ? c & (63u >> count) : 0xfffd;
      for (unsigned j = 0; j < count; ++j) {
        if (i == input.size() || (input[i] & 192) != 128) {
          c = 0xfffd;
          break;
        }
        c = (c << 6) | (input[i++] & 63u);
      }
      if ((count == 2 && c < 2048) || (count == 3 && c < 65536) || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff))
        c = 0xfffd;
    }
    cells.push_back(c < 32 ? 0xfffd : c);
  }
  if (cells.size() != starts.back()) end();
  std::vector<Byte>().swap(input);
  return static_cast<unsigned>(starts.size() - 1);
}
EXPORT("columns") unsigned columns() { return longest; }
EXPORT("row") const Pixel* row(unsigned n, unsigned left, int width, unsigned mark) {
  if (n >= starts.size() - 1 || width < 1 || width > 16384) return nullptr;
  unsigned start = starts[n], length = starts[n + 1] - start;
  unsigned c = length ? cells[start] : 0;
  // ABGR words in little-endian memory.
  Pixel bg = c == '+' ? 0xff304421 : c == '-' ? 0xff302744 : c == '@' ? 0xff533322 : 0xff261e19;
  pixels.assign(static_cast<unsigned>(width * height), mark == 2 ? 0xff71471e : bg);
  for (int y = 0; y < height; ++y)
    std::fill_n(pixels.data() + y * width, std::min(width, 10), mark ? 0xff62d5ff : 0xff433832);
  char number[12];
  auto last = std::to_chars(number, number + 12, n + 1).ptr;
  for (auto p = number; p != last; ++p)
    paint(static_cast<unsigned>(*p), 152 - static_cast<int>(last - p) * cell, width, 0xffb3a698);
  for (int x = 168; x < width && left < length; x += cell, ++left)
    paint(cells[start + left], x, width, c == '+' ? 0xffb4f9a8 : c == '-' ? 0xffbdbaff : 0xfff6ede7);
  return pixels.data();
}

// FreeType has no environment-based configuration in this viewer.
extern "C" char* getenv(const char*) { return nullptr; }
