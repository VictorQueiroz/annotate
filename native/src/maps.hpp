#pragma once
#include "material.hpp"

namespace paint {
inline Map map(Scene& scene, cgltf_data& g, const cgltf_texture_view& view) {
  Map m;
  auto* texture = view.texture;
  if (!texture) return m;
  auto* image = texture->has_webp ? texture->webp_image : texture->image;
  if (!image) return m;
  m.image = &scene.images[Size(image - g.images)];
  m.image->used = true;
  if (auto* sampler = texture->sampler) {
    m.s = int(sampler->wrap_s);
    m.t = int(sampler->wrap_t);
    m.nearest = sampler->mag_filter == cgltf_filter_type_nearest;
  }
  auto& tx = view.transform;
  if (view.has_transform) {
    m.scale = {tx.scale[0], tx.scale[1]};
    m.offset = {tx.offset[0], tx.offset[1]};
    m.c = std::cos(tx.rotation);
    m.sn = std::sin(tx.rotation);
  }
  m.channel = (tx.has_texcoord ? tx.texcoord : view.texcoord) == 1 ? 1 : 0;
  return m;
}
inline void load(Scene& scene, cgltf_data& g) {
  scene.images.resize(g.images_count);
  for (Size i = 0; i < g.images_count; ++i) {
    auto& image = g.images[i];
    auto& out = scene.images[i];
    out.uri = image.uri;
    if (auto* b = image.buffer_view) {
      out.data = cgltf_buffer_view_data(b);
      out.size = b->size;
    }
  }
  scene.materials.resize(g.materials_count + 1);
  for (Size i = 0; i < g.materials_count; ++i) {
    auto& m = g.materials[i];
    auto& p = m.pbr_metallic_roughness;
    auto& out = scene.materials[i];
    out.base = map(scene, g, p.base_color_texture);
    out.mr = map(scene, g, p.metallic_roughness_texture);
    out.normal = map(scene, g, m.normal_texture);
    out.occlusion = map(scene, g, m.occlusion_texture);
    out.emission = map(scene, g, m.emissive_texture);
    out.strength = m.occlusion_texture.scale;
    out.bump = m.normal_texture.scale;
    out.glow = V{m.emissive_factor[0], m.emissive_factor[1], m.emissive_factor[2]} *
               (m.has_emissive_strength ? m.emissive_strength.emissive_strength : 1.f);
    out.unlit = m.unlit;
    out.twoSided = m.double_sided;
    out.alpha = p.base_color_factor[3];
    out.cutoff = m.alpha_cutoff;
    out.mode = m.alpha_mode == cgltf_alpha_mode_mask    ? Mode::mask
               : m.alpha_mode == cgltf_alpha_mode_blend ? Mode::blend
                                                        : Mode::opaque;
    out.metallic = p.metallic_factor;
    out.roughness = p.roughness_factor;
  }
}
inline void load(Scene& scene, ufbx_scene& f) {
  scene.images.resize(f.texture_files.count);
  for (Size i = 0; i < scene.images.size(); ++i) {
    auto& file = f.texture_files.data[i];
    auto& image = scene.images[i];
    image.uri = file.relative_filename.data;
    image.data = file.content.data;
    image.size = file.content.size;
  }
  scene.materials.resize(f.materials.count + 1);
  auto texture = [&](const ufbx_material_map& property) {
    Map m;
    if (auto* tex = property.texture; tex && tex->has_file && tex->file_index < scene.images.size()) {
      m.image = &scene.images[tex->file_index];
      m.image->used = true;
    }
    return m;
  };
  for (auto* mat : f.materials) {
    auto& p = mat->pbr;
    auto& out = scene.materials[mat->typed_id];
    out.fbx = true;
    out.base = texture(p.base_color);
    out.mr = texture(p.roughness);
    out.metal = texture(p.metalness);
    out.normal = texture(p.normal_map);
    out.occlusion = texture(p.ambient_occlusion);
    out.emission = texture(p.emission_color);
    auto glow = p.emission_color.value_vec3;
    out.glow = V{float(glow.x), float(glow.y), float(glow.z)} * float(p.emission_factor.value_real);
    out.metallic = p.metalness.has_value ? float(p.metalness.value_real) : out.metal.image ? 1.f : 0.f;
    out.roughness = p.roughness.has_value ? float(p.roughness.value_real) : 1;
    out.alpha = p.opacity.has_value ? float(p.opacity.value_real) : 1;
    out.opacity = texture(p.opacity);
    if (out.opacity.image == out.base.image) out.opacity = {};
    if (out.base.image || out.opacity.image || out.alpha < 1) out.mode = Mode::blend;
  }
}
}  // namespace paint
