# Annotate 0.17.0

- Review unified patches with line-range comments, jump-to-line navigation and a virtualized FreeType viewer.
- Run audio interval marking and video region editing in the C++23 Clang/WASI engine. Browser playback and device integration remain native to the host.
- Build the three WebAssembly reactors with CMake and LLVM, without Emscripten.

[Patch job example](GUIDE.md#patch-review) · [Build and test instructions](README.md#work-on-it)

Existing recording and video annotations retain their time units. Patch ranges are zero-based and end-exclusive.
