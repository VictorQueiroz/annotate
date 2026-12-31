#pragma once
#include <array>
#include <cstdint>
#include <vector>

#include "mesh.hpp"

// Material data is independent of the file format and the display device.
// RGB operations and compositing are in linear light.
namespace paint {
using V = mesh::Point;
using Size = std::size_t;
constexpr V white{1, 1, 1};
inline V operator+(V a, V b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
inline V operator*(V a, float f) { return {a.x * f, a.y * f, a.z * f}; }
inline V operator*(V a, V b) { return {a.x * b.x, a.y * b.y, a.z * b.z}; }
inline V cross(V a, V b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
inline float dot(V a, V b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
inline V unit(V p) { return p * (1 / std::sqrt(std::max(1e-30f, dot(p, p)))); }
inline V mix(V a, V b, float t) { return a + (b - a) * t; }
inline float sat(float f) { return std::clamp(f, 0.f, 1.f); }
struct UV {
  float u = 0, v = 0;
};
struct Detail {
  V normal{};
  float alpha = 1;
  UV uv[2]{};
};
struct Image {
  const char* uri = nullptr;
  const void* data = nullptr;
  Size size = 0;
  int width = 0, height = 0;
  std::vector<uint8_t> rgba;
  bool used = false;
  Size offset = 0;
};
struct Sample {
  V rgb = white;
  float a = 1;
};
inline Sample mix(Sample a, Sample b, float t) { return {mix(a.rgb, b.rgb, t), a.a + (b.a - a.a) * t}; }
struct Map {
  Image* image = nullptr;
  int s = 10497, t = 10497, channel = 0;
  bool nearest = false;
  UV offset{}, scale{1, 1};
  float c = 1, sn = 0;
  UV coordinates(const UV* uv) const {
    auto [u, v] = uv[channel];
    return {offset.u + c * u * scale.u - sn * v * scale.v, offset.v + sn * u * scale.u + c * v * scale.v};
  }
  static int wrap(int i, int n, int mode) {
    if (mode == 33071) return std::clamp(i, 0, n - 1);
    int period = mode == 33648 ? 2 * n : n;
    int k = i % period;
    if (k < 0) k += period;
    return k < n ? k : period - 1 - k;
  }
  Sample sample(const UV* uv) const {
    if (!image || !image->width) return {};
    auto [u, v] = coordinates(uv);
    int w = image->width, h = image->height;
    float x = u * float(w) - .5f, y = v * float(h) - .5f;
    if (!(std::abs(x) < 1e9f && std::abs(y) < 1e9f)) return {};
    auto read = [&](int i, int j) {
      auto* p = image->rgba.data() + 4 * (wrap(j, h, t) * w + wrap(i, w, s));
      auto value = [&](uint8_t k) { return float(k) / 255; };
      return Sample{{value(p[0]), value(p[1]), value(p[2])}, p[3] / 255.f};
    };
    if (nearest) return read(int(std::floor(x + .5f)), int(std::floor(y + .5f)));
    int i = int(std::floor(x)), j = int(std::floor(y));
    return mix(mix(read(i, j), read(i + 1, j), x - float(i)), mix(read(i, j + 1), read(i + 1, j + 1), x - float(i)),
               y - float(j));
  }
};
enum class Mode { opaque, mask, blend };
struct Material {
  Map base, mr, normal, occlusion, emission, opacity, metal;
  float metallic = 0, roughness = 1, alpha = 1, cutoff = .5f, strength = 1, bump = 1;
  V glow{};
  Mode mode = Mode::opaque;
  bool unlit = false, twoSided = true, fbx = false;
  std::array<const Map*, 7> maps() const { return {&base, &mr, &normal, &occlusion, &emission, &opacity, &metal}; }
};
struct Scene {
  std::vector<Image> images;
  std::vector<Material> materials;
  std::vector<Detail> details;
  std::vector<Size> faces;
  void add(Detail detail, Size material) {
    if (details.size() % 3 == 0) {
      faces.push_back(material);
    }
    details.push_back(detail);
  }
};

}  // namespace paint
