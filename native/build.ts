// Tests the engine, builds it for the browser and puts it into the page. It needs LLVM's Clang, CMake, Ninja and a WASI
// system root: `brew install llvm lld cmake ninja wasi-libc wasi-runtimes`. The result is committed, so that nobody who
// only uses or changes the rest needs them.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sources } from "./sources.ts";

const llvm = process.env.LLVM ?? "/opt/homebrew/opt/llvm/bin",
  here = import.meta.dirname,
  env = { ...process.env, CC: `${llvm}/clang`, PATH: `${llvm}:${process.env.PATH}`, CXX: `${llvm}/clang++` };
const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, { cwd: here, env, stdio: ["ignore", "inherit", "inherit"] });

for (const preset of ["test", "wasm"]) {
  run("cmake", "--preset", preset, "-DANNOTATE_TIDY=ON");
  run("cmake", "--build", "--preset", preset);
}
run("ctest", "--preset", "test");

const work = mkdtempSync(join(tmpdir(), "annotate-native-"));
try {
  // The module says which sources it is from. test/engine.test.ts compares it with those that are here.
  const mark = join(work, "sources");
  writeFileSync(mark, sources());
  run("llvm-objcopy", `--add-section=sources=${mark}`, "build/wasm/annotate.wasm", "../page/engine.wasm");
  run("llvm-objcopy", `--add-section=sources=${mark}`, "build/wasm/model.wasm", "../page/model.wasm");
  run("llvm-objcopy", `--add-section=sources=${mark}`, "build/wasm/diff.wasm", "../page/diff.wasm");
} finally {
  rmSync(work, { recursive: true });
}
