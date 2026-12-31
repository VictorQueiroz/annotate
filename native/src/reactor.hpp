#pragma once
#include <cstdlib>

namespace std::inline _LIBCPP_ABI_NAMESPACE {
[[noreturn]] void __libcpp_verbose_abort(const char*, ...) noexcept { __builtin_trap(); }
}  // namespace std::inline _LIBCPP_ABI_NAMESPACE
void* operator new(std::size_t size) {
  void* made = std::malloc(size ? size : 1);
  if (!made) __builtin_trap();
  return made;
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }
