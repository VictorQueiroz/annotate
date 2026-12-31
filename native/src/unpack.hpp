#pragma once
#include <draco/compression/decode.h>
#include <meshoptimizer.h>

#include <memory>
#include <vector>

// Normalize extensions to ordinary, owned views once, before animation,
// skinning or drawing. One decoder and allocation budget per WASM instance.
namespace unpack {
using Size = std::size_t;
struct Block {
  cgltf_buffer backing{};
  cgltf_buffer_view view{};
  std::vector<uint8_t> bytes;
};
inline std::vector<std::unique_ptr<Block>> decoded;
inline Size remaining = 384u << 20;
inline bool fits(Size total, Size offset, uint64_t size) { return offset <= total && size <= total - offset; }
inline uint8_t* storage(cgltf_buffer_view*& view, Size size) {
  if (!size || size > remaining) return nullptr;
  remaining -= size;
  auto& b = *decoded.emplace_back(std::make_unique<Block>());
  b.bytes.resize(size);
  b.backing.data = b.bytes.data();
  b.backing.size = size;
  if (!view) view = &b.view;
  view->buffer = &b.backing;
  view->size = size;
  view->offset = 0;
  return b.bytes.data();
}
inline uint8_t* dense(cgltf_accessor& a) {
  Size stride = cgltf_calc_size(a.type, a.component_type);
  if (!stride || a.count > remaining / stride) return nullptr;
  a.stride = stride;
  a.offset = 0;
  a.buffer_view = nullptr;
  a.is_sparse = false;
  return storage(a.buffer_view, a.count * stride);
}
inline bool meshopt(cgltf_buffer_view& view) {
  auto& m = view.meshopt_compression;
  if (!m.buffer || !m.buffer->data || !fits(m.buffer->size, m.offset, m.size) || !m.count ||
      uint64_t(m.stride) * m.count != view.size || !m.stride || m.stride > 256 ||
      (view.stride && view.stride != m.stride))
    return false;
  const auto* src = static_cast<const uint8_t*>(m.buffer->data) + m.offset;
  auto* ptr = &view;
  auto* dst = storage(ptr, view.size);
  if (!dst) return false;
  if (m.mode == cgltf_meshopt_compression_mode_attributes) {
    if (m.stride % 4 || meshopt_decodeVertexBuffer(dst, m.count, m.stride, src, m.size)) return false;
    switch (m.filter) {
      case cgltf_meshopt_compression_filter_none:
        break;
      case cgltf_meshopt_compression_filter_octahedral:
        if (m.stride != 4 && m.stride != 8) return false;
        meshopt_decodeFilterOct(dst, m.count, m.stride);
        break;
      case cgltf_meshopt_compression_filter_quaternion:
        if (m.stride != 8) return false;
        meshopt_decodeFilterQuat(dst, m.count, m.stride);
        break;
      case cgltf_meshopt_compression_filter_exponential:
        meshopt_decodeFilterExp(dst, m.count, m.stride);
        break;
      case cgltf_meshopt_compression_filter_color:
        if (m.stride != 4 && m.stride != 8) return false;
        meshopt_decodeFilterColor(dst, m.count, m.stride);
        break;
      default:
        return false;
    }
  } else {
    if ((m.stride != 2 && m.stride != 4) || m.filter != cgltf_meshopt_compression_filter_none) return false;
    if (m.mode == cgltf_meshopt_compression_mode_triangles) {
      if (m.count % 3 || meshopt_decodeIndexBuffer(dst, m.count, m.stride, src, m.size)) return false;
    } else if (m.mode != cgltf_meshopt_compression_mode_indices ||
               meshopt_decodeIndexSequence(dst, m.count, m.stride, src, m.size))
      return false;
  }
  view.has_meshopt_compression = false;
  return true;
}
inline bool sparse(cgltf_accessor& a) {
  const auto& s = a.sparse;
  const Size width = cgltf_calc_size(a.type, a.component_type), step = cgltf_component_size(s.indices_component_type);
  if (!s.count || s.count > a.count || !width ||
      (s.indices_component_type != cgltf_component_type_r_8u &&
       s.indices_component_type != cgltf_component_type_r_16u &&
       s.indices_component_type != cgltf_component_type_r_32u) ||
      !fits(s.indices_buffer_view->size, s.indices_byte_offset, uint64_t(step) * s.count) ||
      !fits(s.values_buffer_view->size, s.values_byte_offset, uint64_t(width) * s.count))
    return false;
  const auto* indices = cgltf_buffer_view_data(s.indices_buffer_view) + s.indices_byte_offset;
  const auto* values = cgltf_buffer_view_data(s.values_buffer_view) + s.values_byte_offset;
  const auto base = a;
  auto* dst = dense(a);
  if (!dst) return false;
  if (base.buffer_view) {
    auto* src = cgltf_buffer_view_data(base.buffer_view) + base.offset;
    for (Size i = 0; i < a.count; ++i) std::memcpy(dst + i * width, src + i * base.stride, width);
  }
  uint32_t previous = 0;
  for (Size i = 0; i < s.count; ++i) {
    uint32_t at = 0;
    std::memcpy(&at, indices + i * step, step);
    if (at >= a.count || (i && at <= previous)) return false;
    std::memcpy(dst + at * width, values + i * width, width);
    previous = at;
  }
  return true;
}

inline bool draco_mesh(cgltf_primitive& p) {
  auto& d = p.draco_mesh_compression;
  draco::DecoderBuffer data;
  data.Init(reinterpret_cast<const char*>(cgltf_buffer_view_data(d.buffer_view)), d.buffer_view->size);
  draco::Decoder decoder;
  auto result = decoder.DecodeMeshFromBuffer(&data);
  if (!result.ok()) return false;
  const auto& mesh = *result.value();
  if (mesh.num_faces() > 1000000 || mesh.num_points() > 3000000 || !p.indices ||
      mesh.num_faces() * 3 != p.indices->count)
    return false;
  p.indices->component_type = cgltf_component_type_r_32u;
  auto* indices = reinterpret_cast<uint32_t*>(dense(*p.indices));
  if (!indices) return false;
  for (Size f = 0; f < mesh.num_faces(); ++f)
    for (const auto& point : mesh.face(draco::FaceIndex(f))) *indices++ = point.value();
  for (Size i = 0; i < d.attributes_count; ++i) {
    auto& entry = d.attributes[i];
    const auto* attribute = mesh.GetAttributeByUniqueId(reinterpret_cast<uintptr_t>(entry.data) - 1);
    cgltf_accessor* a = nullptr;
    for (Size k = 0; k < p.attributes_count; ++k)
      if (!std::strcmp(p.attributes[k].name, entry.name)) a = p.attributes[k].data;
    if (!a || !attribute || a->count != mesh.num_points() ||
        cgltf_num_components(a->type) != attribute->num_components())
      return false;
    auto* dst = dense(*a);
    if (!dst) return false;
    for (Size j = 0; j < a->count; ++j, dst += a->stride) {
      auto index = attribute->mapped_index(draco::PointIndex(j));
      auto copy = [&]<class T>() { return attribute->ConvertValue(index, reinterpret_cast<T*>(dst)); };
      bool ok = false;
      switch (a->component_type) {
        case cgltf_component_type_r_32f:
          ok = copy.template operator()<float>();
          break;
        case cgltf_component_type_r_32u:
          ok = copy.template operator()<uint32_t>();
          break;
        case cgltf_component_type_r_16:
          ok = copy.template operator()<int16_t>();
          break;
        case cgltf_component_type_r_16u:
          ok = copy.template operator()<uint16_t>();
          break;
        case cgltf_component_type_r_8:
          ok = copy.template operator()<int8_t>();
          break;
        case cgltf_component_type_r_8u:
          ok = copy.template operator()<uint8_t>();
          break;
        default:
          break;
      }
      if (!ok) return false;
    }
  }
  p.has_draco_mesh_compression = false;
  return true;
}
inline bool prepare(cgltf_data& g) {
  for (Size i = 0; i < g.buffer_views_count; ++i) {
    auto& v = g.buffer_views[i];
    if (v.has_meshopt_compression && !meshopt(v)) return false;
    if (!v.buffer || !v.buffer->data || !fits(v.buffer->size, v.offset, v.size)) return false;
  }
  for (Size i = 0; i < g.accessors_count; ++i) {
    auto& a = g.accessors[i];
    if (!a.count || a.count > 16000000 || a.stride > 256) return false;
    if (a.buffer_view && !fits(a.buffer_view->size, a.offset,
                               uint64_t(a.count - 1) * a.stride + cgltf_calc_size(a.type, a.component_type)))
      return false;
    if (a.is_sparse && !sparse(a)) return false;
  }
  for (Size i = 0; i < g.meshes_count; ++i)
    for (Size k = 0; k < g.meshes[i].primitives_count; ++k) {
      auto& p = g.meshes[i].primitives[k];
      if (p.has_draco_mesh_compression && !draco_mesh(p)) return false;
    }
  return cgltf_validate(&g) == cgltf_result_success;
}
}  // namespace unpack
