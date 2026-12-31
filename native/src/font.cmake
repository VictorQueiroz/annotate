enable_language(C)
set(ft "${imports}/freetype-VER-2-14-1")
file(DOWNLOAD https://codeload.github.com/freetype/freetype/tar.gz/refs/tags/VER-2-14-1
  "${imports}/font.tar.gz" EXPECTED_HASH SHA256=44bd69d1f0750603410cfd4f26f1c5523c5a3a087a2dfa8639b757dc7c6677be TLS_VERIFY ON)
if(NOT EXISTS "${ft}/include/ft2build.h")
  file(ARCHIVE_EXTRACT INPUT "${imports}/font.tar.gz" DESTINATION "${imports}")
endif()
# Memory-backed TrueType only. No filesystem driver or optional system libraries.
file(WRITE "${imports}/modules.h" [[
FT_USE_MODULE(FT_Driver_ClassRec, tt_driver_class)
FT_USE_MODULE(FT_Module_Class, sfnt_module_class)
FT_USE_MODULE(FT_Renderer_Class, ft_smooth_renderer_class)
]])
add_library(font STATIC ${ft}/src/base/ftbitmap.c ${ft}/src/base/ftmm.c ${ft}/src/gzip/ftgzip.c ${ft}/src/base/ftbase.c ${ft}/src/base/ftinit.c ${ft}/src/base/ftsystem.c
  ${ft}/src/base/ftdebug.c ${ft}/src/truetype/truetype.c ${ft}/src/sfnt/sfnt.c ${ft}/src/smooth/smooth.c)
target_include_directories(font SYSTEM PUBLIC "${ft}/include" PRIVATE "${imports}")
target_compile_definitions(font PRIVATE FT2_BUILD_LIBRARY FT_CONFIG_MODULES_H="modules.h" FT_CONFIG_OPTION_DISABLE_STREAM_SUPPORT)
add_executable(diff src/diff.cpp)
target_link_libraries(diff PRIVATE font setjmp)
target_compile_options(font PRIVATE -mllvm -wasm-enable-sjlj)
target_compile_options(diff PRIVATE -mllvm -wasm-enable-sjlj)
