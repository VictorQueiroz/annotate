#pragma once
#include "material.hpp"

namespace paint {
// Device ABI: eight vec4 attributes and one dynamically aligned material block.
// UV transforms happen once per corner, never in the inner texture filter loop.
using Quad = std::array<float, 4>;
struct GpuVertex {
  V p;
  float selected;
  V color;
  float alpha;
  V normal;
  float pad;
  V tangent;
  float handedness;
  UV uv[8];
};
struct Block {
  Quad factors, glow, flags, atlas, maps[7], padding[5];
};
struct Batch {
  uint32_t first, count, material, blend;
};
static_assert(sizeof(GpuVertex) == 128 && sizeof(Block) == 256 && sizeof(Batch) == 16);

// Shared render graph for native and browser adapters. Select the next
// covered depth, then shade that layer against the original opaque depth.
enum Phase : uint32_t { solid, prepass, firstDepth, nextDepth, composite, finish };
struct Pass {
  uint32_t phase, read, write;
};
inline std::vector<Pass> plan(std::span<const Batch> batches) {
  uint32_t count = 0;
  for (auto b : batches)
    if (b.blend) count += b.count / 3;
  if (!count) return {{solid, 0, 0}};
  std::vector<Pass> passes{{prepass, 0, 0}};
  for (uint32_t i = 0; i < std::min(8u, count); ++i) {
    passes.push_back({i ? nextDepth : firstDepth, 1 - i % 2, i % 2});
    passes.push_back({composite, i % 2, 0});
  }
  passes.push_back({finish, 0, 0});
  return passes;
}
struct Stream {
  std::vector<GpuVertex> vertices;
  std::vector<Block> blocks;
  std::vector<Batch> batches;
  std::vector<uint8_t> atlas;
  Size width = 1, height = 1;
  // Pack images as consecutive texels without rescaling, gutters or power-of-two
  // restrictions. The shaders wrap in the original image before atlas lookup.
  void pack(Scene& scene) {
    Size pixels = 0;
    for (auto& img : scene.images) {
      img.offset = pixels;
      pixels += img.rgba.size() / 4;
    }
    while (width * width < pixels && width < 8192) width *= 2;
    height = std::max(Size(1), (pixels + width - 1) / width);
    atlas.resize(width * height * 4);
    for (auto& img : scene.images) std::copy(img.rgba.begin(), img.rgba.end(), atlas.data() + img.offset * 4);
    for (const auto& m : scene.materials) {
      Block b{};
      b.factors = {m.metallic, m.roughness, m.strength, m.bump};
      b.glow = {m.glow.x, m.glow.y, m.glow.z, m.alpha};
      b.flags = {float(m.mode), m.cutoff, float(m.unlit), float(m.fbx)};
      b.atlas = {float(width), float(height), 0, 0};
      Size k = 0;
      for (auto map : m.maps()) {
        auto wrap = [](int mode) { return mode == 33071 ? 1 : mode == 33648 ? 2 : 0; };
        if (auto* img = map->image) {
          const auto row = img->offset / width;
          b.maps[k] = {float(img->offset % width), float(row),
                       float(img->width * 8 + wrap(map->s) + (map->nearest ? 4 : 0)),
                       float(img->height * 8 + wrap(map->t))};
        }
        ++k;
      }
      blocks.push_back(b);
    }
  }
  void prepare(Scene& scene, std::span<const mesh::Vertex> src, std::span<const mesh::Vertex> projected, float yaw,
               float pitch, Size first, Size end) {
    if (blocks.empty()) {
      pack(scene);
      Block backdrop{};
      backdrop.flags[2] = 1;
      backdrop.glow[3] = 1;
      blocks.push_back(backdrop);
    }
    vertices.reserve(src.size() + 3);
    vertices.resize(src.size());
    batches.clear();
    float cy = std::cos(yaw), sy = std::sin(yaw), cp = std::cos(pitch), sp = std::sin(pitch);
    auto rotate = [&](V p) {
      float z = sy * p.x + cy * p.z;
      return V{cy * p.x - sy * p.z, cp * p.y - sp * z, sp * p.y + cp * z};
    };
    Size cursor = 0;
    auto emit = [&](Size i) {
      auto index = scene.faces[i / 3];
      auto& m = scene.materials[index];
      auto* info = scene.details.data() + i;
      auto a = projected[i].p, b = projected[i + 1].p - a, c = projected[i + 2].p - a;
      if (!m.twoSided && b.x * c.y - b.y * c.x <= 0) return;
      if (batches.empty() || batches.back().material != index)
        batches.push_back({uint32_t(cursor), 0, uint32_t(index), uint32_t(m.mode == Mode::blend)});
      batches.back().count += 3;
      V ab = rotate(src[i + 1].p - src[i].p), ac = rotate(src[i + 2].p - src[i].p);
      V face = unit(cross(ab, ac));
      if (face.z < 0) face = face * (-1);
      V tangent{}, bitangent{};
      if (m.normal.image) {
        auto uv = m.normal.coordinates(info[0].uv), s = m.normal.coordinates(info[1].uv),
             t = m.normal.coordinates(info[2].uv);
        float du = s.u - uv.u, dv = s.v - uv.v, eu = t.u - uv.u, ev = t.v - uv.v,
              sign = du * ev - dv * eu < 0 ? -1.f : 1.f;
        tangent = unit((ab * ev - ac * dv) * sign);
        bitangent = unit((ac * du - ab * eu) * sign);
      }
      for (Size j = 0; j < 3; ++j) {
        V n = rotate(info[j].normal);
        if (dot(n, n) < 1e-10f) n = face;
        else if (dot(n, face) < 0) n = n * (-1);
        auto v = src[i + j];
        auto& out = vertices[cursor++];
        out = {projected[i + j].p,
               float(i >= first && i < end),
               {v.r, v.g, v.b},
               info[j].alpha,
               n,
               0,
               tangent,
               dot(cross(n, tangent), bitangent) < 0 ? -1.f : 1.f,
               {}};
        Size k = 0;
        for (auto map : m.maps()) out.uv[k++] = map->coordinates(info[j].uv);
      }
    };
    // Partition by pass, not by centroid. Each pixel has its own order.
    for (bool blend : {false, true})
      for (Size i = 0; i < src.size(); i += 3)
        if ((scene.materials[scene.faces[i / 3]].mode == Mode::blend) == blend) emit(i);
    vertices.resize(cursor);
    if (!batches.empty() && batches.back().blend) {
      // The final under-composite needs a background behind empty pixels.
      batches.push_back({uint32_t(cursor), 3, uint32_t(blocks.size() - 1), 0});
      for (V p : {V{-1, -1, .9999f}, V{3, -1, .9999f}, V{-1, 3, .9999f}}) {
        GpuVertex v{};
        v.p = p;
        v.color = {.00719441f, .01002283f, .0173891f};
        v.alpha = 1;
        vertices.push_back(v);
      }
    }
  }
};

// A tap tests only one ray. No CPU framebuffer, readback or resolution dependency.
inline int hit(const Scene& scene, std::span<const mesh::Vertex> vertices, float x, float y) {
  int owner = -1;
  float nearest = 1;
  for (Size i = 0; i < vertices.size(); i += 3) {
    auto& m = scene.materials[scene.faces[i / 3]];
    auto a = vertices[i].p, b = vertices[i + 1].p - a, c = vertices[i + 2].p - a;
    float det = b.x * c.y - b.y * c.x;
    if (det == 0 || (!m.twoSided && det < 0)) continue;
    float u = ((x - a.x) * c.y - (y - a.y) * c.x) / det, v = ((y - a.y) * b.x - (x - a.x) * b.y) / det, w = 1 - u - v;
    float z = a.z + u * b.z + v * c.z;
    if (!(u >= 0 && v >= 0 && w >= 0 && z < nearest)) continue;
    if (m.mode != Mode::opaque) {
      auto* info = scene.details.data() + i;
      UV uv[2];
      for (Size h = 0; h < 2; ++h) {
        auto s = info[0].uv[h], t = info[1].uv[h], r = info[2].uv[h];
        uv[h] = {s.u * w + t.u * u + r.u * v, s.v * w + t.v * u + r.v * v};
      }
      float alpha = sat(m.base.sample(uv).a * m.alpha * (info[0].alpha * w + info[1].alpha * u + info[2].alpha * v) *
                        m.opacity.sample(uv).rgb.x);
      if (m.mode == Mode::mask ? alpha < m.cutoff : alpha <= 0) continue;
    }
    nearest = z;
    owner = int(i);
  }
  return owner;
}
}  // namespace paint
