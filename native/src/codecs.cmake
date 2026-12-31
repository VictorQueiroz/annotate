# The WASI reactor only needs mesh decoding. Don't build the third-party
# tools, file readers, encoders, or their separate platform toolchains.
function(codec repo version folder name hash)
  set(archive "${imports}/${name}.tar.gz")
  file(DOWNLOAD "https://codeload.github.com/${repo}/tar.gz/refs/tags/${version}"
    "${archive}" EXPECTED_HASH "SHA256=${hash}" TLS_VERIFY ON)
  if(NOT EXISTS "${imports}/${folder}/.ready")
    file(ARCHIVE_EXTRACT INPUT "${archive}" DESTINATION "${imports}" PATTERNS "${folder}/src/*")
    file(TOUCH "${imports}/${folder}/.ready")
  endif()
  set(${name} "${imports}/${folder}/src" PARENT_SCOPE)
endfunction()
codec(google/draco 1.5.9 draco-1.5.9 draco 5b84e0e212ccc7b03ace681760a65a66fe2481a5f54df65154cfc8f0cbb87148)
codec(zeux/meshoptimizer v1.3 meshoptimizer-1.3 meshopt ca4f47d451201593904b9e3067fa54b65db94bc34ab5173864950862b748a145)

# Match Draco's glTF profile.
file(CONFIGURE OUTPUT "${imports}/draco/draco_features.h" CONTENT [[
#pragma once
#define DRACO_MESH_COMPRESSION_SUPPORTED
#define DRACO_NORMAL_ENCODING_SUPPORTED
#define DRACO_STANDARD_EDGEBREAKER_SUPPORTED
#define DRACO_BACKWARDS_COMPATIBILITY_SUPPORTED
]])
set(d "${draco}/draco")
file(GLOB decoders "${d}/attributes/*.cc" "${d}/core/*.cc"
  "${d}/compression/attributes/*decoder*.cc" "${d}/compression/bit_coders/*decoder.cc"
  "${d}/compression/mesh/*decoder*.cc")
list(FILTER decoders EXCLUDE REGEX "/[^/]*(test|encoder|cycle_timer|kd_tree)[^/]*$")
add_library(codecs STATIC ${decoders}
  ${d}/compression/decode.cc ${d}/compression/entropy/symbol_decoding.cc
  ${d}/compression/point_cloud/point_cloud_decoder.cc
  ${d}/mesh/mesh.cc ${d}/mesh/corner_table.cc ${d}/mesh/mesh_attribute_corner_table.cc
  ${d}/point_cloud/point_cloud.cc ${d}/metadata/metadata.cc
  ${d}/metadata/geometry_metadata.cc ${d}/metadata/metadata_decoder.cc
  ${meshopt}/indexcodec.cpp ${meshopt}/vertexcodec.cpp ${meshopt}/vertexfilter.cpp)
target_include_directories(codecs SYSTEM PUBLIC "${imports}" "${draco}" "${meshopt}")
target_compile_options(codecs PRIVATE -w -fno-exceptions -fno-rtti -msimd128 -mbulk-memory)
target_link_libraries(model PRIVATE codecs)

# Draco attribute IDs are not accessor indices. Keep cgltf's encoded ID+1
# instead of rebasing these specific entries onto the accessor table.
file(READ "${imports}/cgltf.h" parser)
string(REPLACE "CGLTF_PTRFIXUP_REQ(data->meshes[i].primitives[j].draco_mesh_compression.attributes[m].data, data->accessors, data->accessors_count);" "(void)m;" parser "${parser}")
file(CONFIGURE OUTPUT "${imports}/scene_gltf.h" CONTENT "${parser}" @ONLY)
