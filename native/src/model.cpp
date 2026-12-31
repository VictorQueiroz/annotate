#define CGLTF_IMPLEMENTATION
#include <scene_gltf.h>
#include <ufbx.h>

#include <array>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <vector>

#include "draw.hpp"
#include "maps.hpp"
#include "mesh.hpp"
#include "unpack.hpp"

#define EXPORT(name) __attribute__((export_name(name))) extern "C"

#include "reactor.hpp"

// Draco uses virtual interfaces. A pure virtual call must trap, not link stderr.
extern "C" void __cxa_pure_virtual() { __builtin_trap(); }

// One isolated reactor per scene. No file system or network: the host supplies
// verified buffers and drops the entire instance when the view goes away.
namespace {
using namespace mesh;
using Index = std::size_t;
struct Object {
  const char* name;
  Index first, end;
};
struct Clip {
  const char* name;
  double seconds;
};
std::vector<Object> objects;
std::vector<Clip> clips;
std::vector<Vertex> source, projected;
std::vector<std::uint8_t> input;
constexpr Index limit = 3'000'000;
Point center;
float radius;
int last_clip = -1;
double last_time = 0;
cgltf_data* gltf = nullptr;
ufbx_scene* fbx = nullptr;

paint::Scene materials;
paint::Stream stream;
std::vector<paint::Pass> passes;

bool sample_fbx(int clip, double time) {
  ufbx_scene* scene = fbx;
  if (clip >= 0) {
    auto* stack = fbx->anim_stacks.data[clip];
    ufbx_evaluate_opts opts{};
    opts.evaluate_skinning = true;
    scene = ufbx_evaluate_scene(fbx, stack->anim, stack->time_begin + time, &opts, nullptr);
    if (!scene) return false;
  }
  std::vector<uint32_t> triangles;
  for (const auto* node : scene->nodes) {
    const auto* m = node->mesh;
    if (!m || !fbx->nodes.data[node->typed_id]->visible || !m->num_triangles) continue;
    if (m->num_triangles > (limit - source.size()) / 3) return false;
    Index first = source.size();
    const auto normal_matrix = ufbx_matrix_for_normals(&node->geometry_to_world);
    triangles.resize(m->max_face_triangles * 3);
    for (Index i = 0; i < m->faces.count; ++i) {
      auto face = m->faces.data[i];
      auto count = ufbx_triangulate_face(triangles.data(), triangles.size(), m, face);
      const auto material = i < m->face_material.count ? m->face_material.data[i] : 0;
      ufbx_vec3 base{{{.8, .8, .8}}};
      if (material < node->materials.count) base = node->materials.data[material]->pbr.base_color.value_vec3;
      for (Index j = 0; j < count * 3; ++j) {
        auto index = triangles[j];
        auto p = ufbx_get_vertex_vec3(&m->skinned_position, index);
        if (m->skinned_is_local) p = ufbx_transform_position(&node->geometry_to_world, p);
        auto c = m->vertex_color.exists ? ufbx_get_vertex_vec4(&m->vertex_color, index) : ufbx_vec4{{{1, 1, 1, 1}}};
        paint::Detail detail;
        if (m->skinned_normal.exists) {
          auto n = ufbx_get_vertex_vec3(&m->skinned_normal, index);
          if (m->skinned_is_local) n = ufbx_transform_direction(&normal_matrix, n);
          detail.normal = paint::unit({float(n.x), float(n.y), float(n.z)});
        }
        if (m->vertex_uv.exists) {
          auto uv = ufbx_get_vertex_vec2(&m->vertex_uv, index);
          detail.uv[0] = {float(uv.x), 1 - float(uv.y)};
        }
        detail.alpha = float(c.w);
        materials.add(detail, material < node->materials.count ? node->materials.data[material]->typed_id
                                                               : scene->materials.count);
        source.push_back(
            {{float(p.x), float(p.y), float(p.z)}, float(c.x * base.x), float(c.y * base.y), float(c.z * base.z)});
      }
    }
    if (projected.empty()) objects.push_back({node->name.data, first, source.size()});
  }
  if (scene != fbx) ufbx_free_scene(scene);
  return !source.empty();
}
}  // namespace
EXPORT("input") void* allocate_input(Index size) {
  input.resize(size);
  return input.data();
}
EXPORT("parse") int parse_model(bool is_fbx) {
  if (is_fbx) {
    ufbx_load_opts opts{};
    opts.target_axes = ufbx_axes_right_handed_y_up;
    opts.evaluate_skinning = true;
    opts.ignore_embedded = false;
    opts.temp_allocator.memory_limit = 256 << 20;
    opts.result_allocator.memory_limit = 512 << 20;
    fbx = ufbx_load_memory(input.data(), input.size(), &opts, nullptr);
    if (!fbx) return -1;
    paint::load(materials, *fbx);
    for (auto stack : fbx->anim_stacks) clips.push_back({stack->name.data, stack->time_end - stack->time_begin});
    return 0;
  }
  cgltf_options opts{};
  if (cgltf_parse(&opts, input.data(), input.size(), &gltf) != cgltf_result_success) return -1;
  return static_cast<int>(gltf->buffers_count);
}
EXPORT("uri") const char* uri(Index n) { return gltf->buffers[n].uri; }
EXPORT("buffer") void* buffer(Index n, Index size) {
  auto& b = gltf->buffers[n];
  if (size < b.size || !b.uri) return nullptr;
  b.data = malloc(size);
  return b.data;
}

namespace {
using Matrix = std::array<float, 16>;
static Point transform(const Matrix& m, Point p) {
  auto row = [&](Index i) { return m[i] * p.x + m[i + 4] * p.y + m[i + 8] * p.z + m[i + 12]; };
  return {row(0), row(1), row(2)};
}
std::vector<cgltf_node> rest;
// Identify by file node index, not by joint slot: several skins can share
// one joint and two distinct joints can have the same display name.
struct RigNode {
  Index node;
  int parent;
  bool joint;
};
std::vector<RigNode> rig;
std::vector<mesh::Vertex> markers;

int inspectWeights = -1;

std::vector<std::vector<float>> weights;
static float scalar(const cgltf_accessor* a, Index n) {
  float f = 0;
  if (n < a->count) cgltf_accessor_read_float(a, n, &f, 1);
  return f;
}

// Sample one glTF channel, including the in/out tangents used by cubic splines.
bool animate(const cgltf_animation_channel& ch, float time) {
  auto* node = ch.target_node;
  if (!node) return true;
  auto& s = *ch.sampler;
  auto *in = s.input, *out = s.output;
  Index lo = 0, hi = in->count;
  while (lo + 1 < hi) {
    Index mid = (lo + hi) / 2;
    if (scalar(in, mid) <= time) lo = mid;
    else hi = mid;
  }
  hi = std::min(hi, in->count - 1);
  float start = scalar(in, lo), span = scalar(in, hi) - start;
  float t =
      span > 0 && s.interpolation != cgltf_interpolation_type_step ? std::clamp((time - start) / span, 0.f, 1.f) : 0;
  const bool cubic = s.interpolation == cgltf_interpolation_type_cubic_spline;
  bool rotation = ch.target_path == cgltf_animation_path_type_rotation;
  Index count = rotation ? 4 : 3;
  float* dst = rotation                                                  ? node->rotation
               : ch.target_path == cgltf_animation_path_type_translation ? node->translation
                                                                         : node->scale;
  bool morph = ch.target_path == cgltf_animation_path_type_weights;
  if (morph) {
    auto& w = weights[static_cast<Index>(node - gltf->nodes)];
    count = w.size();
    dst = w.data();
  }
  for (Index j = 0; j < count; ++j) {
    auto read = [&](Index k, Index offset) {
      Index n = cubic ? k * 3 + offset : k;
      if (morph) return scalar(out, n * count + j);
      float value[4]{};
      if (n < out->count) cgltf_accessor_read_float(out, n, value, 4);
      return value[j];
    };
    float a = read(lo, 1), b = read(hi, 1);
    if (cubic) {
      float u = 1 - t;
      dst[j] = u * u * (1 + 2 * t) * a + t * t * (3 - 2 * t) * b + span * u * t * (u * read(lo, 2) - t * read(hi, 0));
    } else dst[j] = a + (b - a) * t;
  }
  if (rotation) {
    auto quat = [](const float* p) { return ufbx_quat{{{p[0], p[1], p[2], p[3]}}}; };
    auto q = ufbx_quat_normalize(quat(dst));
    if (!cubic) {
      float a[4]{}, b[4]{};
      if (!cgltf_accessor_read_float(out, lo, a, 4) || !cgltf_accessor_read_float(out, hi, b, 4)) return false;
      q = ufbx_quat_slerp(quat(a), quat(b), t);
    }
    for (Index j = 0; j < 4; ++j) dst[j] = float(q.v[j]);
  }
  return true;
}

// Cofactors give the inverse transpose up to normalization.
static Point normal_of(const Matrix& m, Point n) {
  using namespace paint;
  V x{m[0], m[1], m[2]}, y{m[4], m[5], m[6]}, z{m[8], m[9], m[10]};
  return unit(cross(y, z) * n.x + cross(z, x) * n.y + cross(x, y) * n.z);
}
struct Joint {
  Matrix world, bind;
};
bool sample_gltf(int clip, float time) {
  std::copy(rest.begin(), rest.end(), gltf->nodes);
  for (Index i = 0; i < rest.size(); ++i) {
    const auto& n = rest[i];
    auto& w = weights[i];
    if (w.empty()) continue;
    auto* original = n.weights ? n.weights : n.mesh->weights;
    if (original) std::copy_n(original, w.size(), w.data());
    else std::fill(w.begin(), w.end(), 0.f);
  }
  if (clip >= 0) {
    const auto& a = gltf->animations[clip];
    for (Index j = 0; j < a.channels_count; ++j)
      if (!animate(a.channels[j], time)) return false;
  }
  auto* scene = gltf->scene ? gltf->scene : gltf->scenes;
  for (Index i = 0; i < rest.size(); ++i) {
    auto& node = gltf->nodes[i];
    if (!node.mesh) continue;
    auto* root = &node;
    while (root->parent) root = root->parent;
    if (scene && std::find(scene->nodes, scene->nodes + scene->nodes_count, root) == scene->nodes + scene->nodes_count)
      continue;
    // EXT_mesh_gpu_instancing: one pickable object per copy, inheriting
    // the animation and ancestors of the node that owns the instances.
    const auto& group = node.mesh_gpu_instancing;
    Index copies = node.has_mesh_gpu_instancing ? group.attributes[0].data->count : 1;
    if (copies > limit / 3) return false;
    for (Index copy = 0; copy < copies; ++copy) {
      Matrix world{};
      if (node.has_mesh_gpu_instancing) {
        cgltf_node local{};
        local.parent = &node;
        local.rotation[3] = 1;
        local.scale[0] = local.scale[1] = local.scale[2] = 1;
        for (Index h = 0; h < group.attributes_count; ++h) {
          const auto& attr = group.attributes[h];
          if (!std::strcmp(attr.name, "TRANSLATION")) {
            if (!cgltf_accessor_read_float(attr.data, copy, local.translation, 3)) return false;
          } else if (!std::strcmp(attr.name, "SCALE")) {
            if (!cgltf_accessor_read_float(attr.data, copy, local.scale, 3)) return false;
          } else if (!std::strcmp(attr.name, "ROTATION")) {
            if (!cgltf_accessor_read_float(attr.data, copy, local.rotation, 4)) return false;
          }
        }
        cgltf_node_transform_world(&local, world.data());
      } else cgltf_node_transform_world(&node, world.data());
      std::vector<Joint> joints;
      if (auto* skin = node.skin) {
        joints.resize(skin->joints_count);
        for (Index j = 0; j < joints.size(); ++j) {
          auto& [matrix, bind] = joints[j];
          cgltf_node_transform_world(skin->joints[j], matrix.data());
          if (auto* a = skin->inverse_bind_matrices) {
            if (j >= a->count || !cgltf_accessor_read_float(a, j, bind.data(), 16)) return false;
          } else bind[0] = bind[5] = bind[10] = bind[15] = 1;
        }
      }
      Index first = source.size();
      for (Index k = 0; k < node.mesh->primitives_count; ++k) {
        auto& prim = node.mesh->primitives[k];
        if (prim.type != cgltf_primitive_type_triangles) continue;
        const auto *position = cgltf_find_accessor(&prim, cgltf_attribute_type_position, 0),
                   *color = cgltf_find_accessor(&prim, cgltf_attribute_type_color, 0),
                   *bone = cgltf_find_accessor(&prim, cgltf_attribute_type_joints, 0),
                   *influence = cgltf_find_accessor(&prim, cgltf_attribute_type_weights, 0);
        if (!position || prim.has_draco_mesh_compression) return false;
        Index count = prim.indices ? prim.indices->count : position->count;
        if (count % 3 || count > limit - source.size()) return false;
        auto* base = prim.material ? prim.material->pbr_metallic_roughness.base_color_factor : nullptr;
        auto* normal = cgltf_find_accessor(&prim, cgltf_attribute_type_normal, 0);
        const cgltf_accessor* coords[2] = {cgltf_find_accessor(&prim, cgltf_attribute_type_texcoord, 0),
                                           cgltf_find_accessor(&prim, cgltf_attribute_type_texcoord, 1)};
        for (Index v = 0; v < count; ++v) {
          Index j = prim.indices ? cgltf_accessor_read_index(prim.indices, v) : v;
          float p[3]{}, n[3]{};
          if (normal && !cgltf_accessor_read_float(normal, j, n, 3)) return false;
          if (j >= position->count || !cgltf_accessor_read_float(position, j, p, 3)) return false;
          for (Index m = 0; m < prim.targets_count; ++m) {
            if (m >= weights[i].size() || weights[i][m] == 0) continue;
            auto& target = prim.targets[m];
            for (Index h = 0; h < target.attributes_count; ++h) {
              auto& attr = target.attributes[h];
              if (attr.type != cgltf_attribute_type_position && attr.type != cgltf_attribute_type_normal) continue;
              auto* dest = attr.type == cgltf_attribute_type_position ? p : n;
              float delta[3]{};
              if (j >= attr.data->count || !cgltf_accessor_read_float(attr.data, j, delta, 3)) return false;
              for (Index l = 0; l < 3; ++l) dest[l] += weights[i][m] * delta[l];
            }
          }
          Point local{p[0], p[1], p[2]}, point = transform(world, local);
          paint::Detail detail;
          Point dir{n[0], n[1], n[2]};
          float selectedWeight = 0;
          if (bone && influence && !joints.empty()) {
            cgltf_uint ids[4]{};
            float w[4]{};
            if (!cgltf_accessor_read_uint(bone, j, ids, 4) || !cgltf_accessor_read_float(influence, j, w, 4))
              return false;
            point = {};
            for (Index l = 0; l < 4; ++l) {
              if (w[l] == 0) continue;
              if (ids[l] >= joints.size()) return false;
              if (inspectWeights >= 0 && node.skin->joints[ids[l]] == gltf->nodes + inspectWeights)
                selectedWeight += w[l];
              auto& joint = joints[ids[l]];
              auto a = transform(joint.world, transform(joint.bind, local));
              point.x += a.x * w[l];
              point.y += a.y * w[l];
              point.z += a.z * w[l];
              if (normal) {
                using namespace paint;
                detail.normal = detail.normal + normal_of(joint.world, normal_of(joint.bind, dir)) * w[l];
              }
            }
          } else if (normal) detail.normal = normal_of(world, dir);
          float c[4] = {1, 1, 1, 1};
          if (color && !cgltf_accessor_read_float(color, j, c, 4)) return false;
          if (base)
            for (Index l = 0; l < 3; ++l) c[l] *= base[l];
          if (inspectWeights >= 0) {
            c[0] = .03f + selectedWeight;
            c[1] = .07f + selectedWeight * .43f;
            c[2] = .26f * (1 - selectedWeight);
          }
          detail.alpha = c[3];
          for (Index h = 0; h < 2; ++h)
            if (coords[h]) {
              float uv[2]{};
              if (!cgltf_accessor_read_float(coords[h], j, uv, 2)) return false;
              detail.uv[h] = {uv[0], uv[1]};
            }
          materials.add(detail, prim.material ? Index(prim.material - gltf->materials) : gltf->materials_count);
          source.push_back({point, c[0], c[1], c[2]});
        }
      }
      if (projected.empty() && source.size() > first) {
        const auto* name = node.name ? node.name : node.mesh->name;
        if (!name && node.parent) name = node.parent->name;
        objects.push_back({name, first, source.size()});
      }
    }
  }
  return !source.empty();
}

bool setup() {
  for (Index i = 0; i < gltf->buffers_count; ++i) {
    auto& b = gltf->buffers[i];
    if (!b.uri && i == 0 && gltf->bin_size >= b.size) b.data = const_cast<void*>(gltf->bin);
    // Meshopt allows an unbacked placeholder for the uncompressed data.
    if (b.uri && !b.data) return false;
  }
  if (!unpack::prepare(*gltf)) return false;
  paint::load(materials, *gltf);
  rest.assign(gltf->nodes, gltf->nodes + gltf->nodes_count);
  weights.resize(rest.size());
  // Only expose active skin chains and animated transforms, not unused skins
  // or helper nodes in another scene.
  std::vector<int> roles(rest.size());
  auto* scene = gltf->scene ? gltf->scene : gltf->scenes;
  auto active = [&](cgltf_node* n) {
    while (n->parent) n = n->parent;
    return !scene || std::find(scene->nodes, scene->nodes + scene->nodes_count, n) != scene->nodes + scene->nodes_count;
  };
  auto add = [&](cgltf_node* node, int role) {
    while (node) {
      auto& value = roles[Index(node - gltf->nodes)];
      if (value >= role) break;
      value = role;
      node = node->parent;
      role = 1;
    }
  };
  for (Index i = 0; i < rest.size(); ++i) {
    auto* node = gltf->nodes + i;
    if (node->skin && node->mesh && active(node))
      for (Index j = 0; j < node->skin->joints_count; ++j) add(node->skin->joints[j], 2);
  }
  for (Index i = 0; i < gltf->animations_count; ++i) {
    const auto& clip = gltf->animations[i];
    for (Index j = 0; j < clip.channels_count; ++j) {
      const auto& ch = clip.channels[j];
      if (ch.target_node && ch.target_path != cgltf_animation_path_type_weights && active(ch.target_node))
        add(ch.target_node, 1);
    }
  }
  for (Index i = 0; i < rest.size(); ++i)
    if (roles[i]) {
      auto* parent = rest[i].parent;
      rig.push_back({i, parent ? int(parent - gltf->nodes) : -1, roles[i] == 2});
    }
  markers.resize(rig.size());
  for (Index i = 0; i < rest.size(); ++i) {
    auto& n = rest[i];
    if (n.has_mesh_gpu_instancing && n.skin) return false;
    if (n.mesh && n.mesh->primitives_count) weights[i].resize(n.mesh->primitives[0].targets_count);
  }
  for (Index i = 0; i < gltf->animations_count; ++i) {
    auto& a = gltf->animations[i];
    float end = 0;
    for (Index j = 0; j < a.samplers_count; ++j) {
      auto* keys = a.samplers[j].input;
      end = std::max(end, scalar(keys, keys->count - 1));
    }
    clips.push_back({a.name, end});
  }
  return true;
}
}  // namespace
EXPORT("finish") Index finish() {
  if (!fbx && (!gltf || !setup())) return 0;
  if (!(fbx ? sample_fbx(-1, 0) : sample_gltf(-1, 0))) return 0;
  Point low = source.front().p, high = low;
  for (auto& v : source) {
    low.x = std::min(low.x, v.p.x);
    low.y = std::min(low.y, v.p.y);
    low.z = std::min(low.z, v.p.z);
    high.x = std::max(high.x, v.p.x);
    high.y = std::max(high.y, v.p.y);
    high.z = std::max(high.z, v.p.z);
  }
  center = {(low.x + high.x) / 2, (low.y + high.y) / 2, (low.z + high.z) / 2};
  auto d = high - low;
  radius = std::sqrt(d.x * d.x + d.y * d.y + d.z * d.z) / 2;
  if (!std::isfinite(radius) || radius <= 0) return 0;
  projected.resize(source.size());
  return objects.size();
}
EXPORT("rigCount") Index rig_count() { return rig.size(); }
EXPORT("nodeId") Index node_id(Index i) { return rig[i].node; }
EXPORT("nodeParent") int node_parent(Index i) { return rig[i].parent; }
EXPORT("nodeJoint") bool node_joint(Index i) { return rig[i].joint; }
EXPORT("nodeName") const char* node_name(Index i) { return rest[rig[i].node].name; }
EXPORT("inspect") void inspect(int node) {
  if (inspectWeights != node) {
    inspectWeights = node >= 0 && Index(node) < rest.size() ? node : -1;
    last_clip = -2;
  }
}
// Each marker carries both projected and world space XYZ, using precisely
// the pose and projection used by the currently displayed skinned mesh.
EXPORT("markers") const mesh::Vertex* rig_pose(float yaw, float pitch, float zoom) {
  for (Index i = 0; i < rig.size(); ++i) {
    Matrix m{};
    cgltf_node_transform_world(gltf->nodes + rig[i].node, m.data());
    markers[i] = {{m[12], m[13], m[14]}, m[12], m[13], m[14]};
  }
  mesh::project_positions(markers, center, radius, yaw, pitch, zoom);
  return markers.data();
}
// Sample a short forward-kinematics path without reskinning vertices, or
// disturbing the visible pose, morph targets or pick buffers.
EXPORT("track") const float* track(Index index, int clip, double from, double to) {
  static std::array<float, 17 * 12> path;
  if (index >= rig.size() || clip < -1 || clip >= int(clips.size())) return nullptr;
  std::vector<cgltf_node> saved(gltf->nodes, gltf->nodes + rest.size());
  bool valid = true;
  for (Index k = 0; k < 17 && valid; ++k) {
    std::copy(rest.begin(), rest.end(), gltf->nodes);
    if (clip >= 0) {
      const auto& animation = gltf->animations[clip];
      for (Index j = 0; j < animation.channels_count; ++j) {
        auto& ch = animation.channels[j];
        if (ch.target_path != cgltf_animation_path_type_weights &&
            !animate(ch, float(from + (to - from) * double(k) / 16)))
          valid = false;
      }
    }
    Matrix world{};
    cgltf_node_transform_world(gltf->nodes + rig[index].node, world.data());
    for (Index col = 0; col < 4; ++col)
      for (Index row = 0; row < 3; ++row) {
        float value = world[col * 4 + row];
        valid = valid && std::isfinite(value);
        path[k * 12 + col * 3 + row] = value;
      }
  }
  std::copy(saved.begin(), saved.end(), gltf->nodes);
  return valid ? path.data() : nullptr;
}
// Reproject the sampled path as the camera orbits without evaluating the clip again.
EXPORT("trail") const mesh::Vertex* trail(const float* path, float yaw, float pitch, float zoom) {
  static std::array<mesh::Vertex, 17> line;
  for (Index i = 0; i < line.size(); ++i) {
    auto* p = path + i * 12 + 9;
    line[i].p = {p[0], p[1], p[2]};
  }
  mesh::project_positions(line, center, radius, yaw, pitch, zoom);
  return line.data();
}
EXPORT("objectName") const char* object_name(Index i) { return objects[i].name; }
EXPORT("clipCount") Index clip_count() { return clips.size(); }
EXPORT("clipName") const char* clip_name(Index i) { return clips[i].name; }
EXPORT("duration") double duration(Index i) { return clips[i].seconds; }
EXPORT("count") Index vertex_count() { return projected.size(); }
EXPORT("drawCount") Index draw_count() { return stream.vertices.size(); }
EXPORT("frame") const paint::GpuVertex* frame(int clip, double time, int object, float yaw, float pitch, float zoom) {
  if (clip < -1 || clip >= int(clips.size())) return nullptr;
  if (clip != last_clip || time != last_time) {
    source.clear();
    materials.details.clear();
    materials.faces.clear();
    if (!(fbx ? sample_fbx(clip, time) : sample_gltf(clip, float(time))) || source.size() != projected.size())
      return nullptr;
    last_clip = clip;
    last_time = time;
  }
  projected = source;
  Object target = object >= 0 && object < int(objects.size()) ? objects[Index(object)] : Object{};
  mesh::project_positions(projected, center, radius, yaw, pitch, zoom);
  stream.prepare(materials, source, projected, yaw, pitch, target.first, target.end);
  passes = paint::plan(stream.batches);
  return stream.vertices.data();
}
EXPORT("pick") int pick_object(float x, float y) {
  int hit = paint::hit(materials, projected, x, y);
  if (hit >= 0)
    for (Index i = 0; i < objects.size(); ++i)
      if (Index(hit) >= objects[i].first && Index(hit) < objects[i].end) return int(i);
  return -1;
}

EXPORT("passes") const void* render_passes() { return passes.data(); }
EXPORT("passCount") Index pass_count() { return passes.size(); }
EXPORT("atlas") const void* atlas() { return stream.atlas.data(); }
EXPORT("width") Index width() { return stream.width; }
EXPORT("height") Index height() { return stream.height; }
EXPORT("uniforms") const void* uniforms() { return stream.blocks.data(); }
EXPORT("blockCount") Index block_count() { return stream.blocks.size(); }
EXPORT("batches") const void* batches() { return stream.batches.data(); }
EXPORT("batchCount") Index batch_count() { return stream.batches.size(); }
EXPORT("images") Index images() { return materials.images.size(); }
EXPORT("used") bool used(Index i) { return materials.images[i].used; }
EXPORT("imageURI") const char* image_uri(Index i) { return materials.images[i].uri; }
EXPORT("imageBytes") const void* image_bytes(Index i) { return materials.images[i].data; }
EXPORT("imageSize") Index image_size(Index i) { return materials.images[i].size; }
EXPORT("texture") void* texture(Index i, int w, int h) {
  if (w < 1 || h < 1 || w > 8192 || h > 8192) return nullptr;
  auto& image = materials.images[i];
  image.width = w;
  image.height = h;
  image.rgba.resize(Index(w * h) * 4);
  return image.rgba.data();
}
