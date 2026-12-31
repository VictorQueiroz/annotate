import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The SHA-256 of everything that the engine is made of. */
export function sources(): string {
  const here = import.meta.dirname,
    files = [
      "CMakeLists.txt",
      "CMakePresets.json",
      "wasm.cmake",
      ...readdirSync(join(here, "src"))
        .sort()
        .map((f) => `src/${f}`),
    ],
    sum = createHash("sha256");
  for (const f of files) sum.update(`${f}\n`).update(readFileSync(join(here, f)));
  return sum.digest("hex");
}
