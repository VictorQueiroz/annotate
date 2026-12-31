find_package(Vulkan REQUIRED COMPONENTS glslc)
foreach(stage vert frag)
  add_custom_command(OUTPUT stroke-${stage}.inc
    COMMAND Vulkan::glslc -mfmt=c ${CMAKE_CURRENT_SOURCE_DIR}/stroke.${stage} -o stroke-${stage}.inc
    DEPENDS stroke.${stage})
  add_custom_command(OUTPUT ${stage}.inc
    COMMAND Vulkan::glslc -mfmt=c ${CMAKE_CURRENT_SOURCE_DIR}/mesh.${stage} -o ${stage}.inc
    DEPENDS mesh.${stage})
endforeach()
add_executable(annotate-gpu gpu.cpp vert.inc frag.inc stroke-vert.inc stroke-frag.inc)
annotate_quality(annotate-gpu)
target_include_directories(annotate-gpu PRIVATE ${CMAKE_CURRENT_BINARY_DIR} ../src)
target_link_libraries(annotate-gpu PRIVATE Vulkan::Headers)
if(APPLE)
  find_file(MOLTEN libMoltenVK.a PATH_SUFFIXES lib REQUIRED)
  target_link_libraries(annotate-gpu PRIVATE ${MOLTEN} "-framework Metal" "-framework Foundation"
    "-framework CoreGraphics" "-framework IOSurface" "-framework QuartzCore" "-framework IOKit"
    "-framework AppKit" "-framework MetalKit")
else()
  target_link_libraries(annotate-gpu PRIVATE Vulkan::Vulkan)
endif()
add_test(NAME offscreen COMMAND annotate-gpu --test)
