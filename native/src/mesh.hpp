#pragma once
#include <algorithm>
#include <cmath>
#include <span>

namespace mesh {
struct Point {
  float x, y, z;
};
inline Point operator-(Point a, Point b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
struct Vertex {
  Point p;
  float r, g, b;
};
static_assert(sizeof(Vertex) == 6 * sizeof(float));

// Orthographic camera. Both GPU families and hit testing use the very same
// triangle stream, with depth increasing from zero (front) to one (back).
inline void project_positions(std::span<Vertex> vertices, Point center, float radius, float yaw, float pitch,
                              float zoom) {
  const float c = std::cos(yaw), s = std::sin(yaw), u = std::cos(pitch), v = std::sin(pitch);
  for (auto& vertex : vertices) {
    auto [x, y, z] = vertex.p - center;
    float a = c * x - s * z, b = s * x + c * z;
    vertex.p = {zoom * a / radius, zoom * (u * y - v * b) / radius, .5f - .49f * std::tanh((v * y + u * b) / radius)};
  }
}
inline int pick(std::span<const Vertex> vertices, float x, float y) {
  float depth = 1;
  int hit = -1;
  for (std::size_t i = 0; i + 2 < vertices.size(); i += 3) {
    auto p = vertices[i].p, a = vertices[i + 1].p - p, b = vertices[i + 2].p - p;
    float det = a.x * b.y - b.x * a.y;
    if (det == 0) continue;
    float u = ((x - p.x) * b.y - (y - p.y) * b.x) / det, v = ((y - p.y) * a.x - (x - p.x) * a.y) / det;
    float z = p.z + u * a.z + v * b.z;
    if (u >= 0 && v >= 0 && u + v <= 1 && z < depth) {
      depth = z;
      hit = static_cast<int>(i);
    }
  }
  return hit;
}
}  // namespace mesh
