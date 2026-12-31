// Only an explicit local command may run Blender, never an HTTP request.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, constants, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
export function preview(source: string) {
  if (!/\.blend$/i.test(source)) throw new Error("Expected a .blend file");
  const hash = () => createHash("sha256").update(readFileSync(source)).digest("hex"),
    sum = hash(),
    target = source + "." + sum + ".glb",
    dir = mkdtempSync(join(tmpdir(), "annotate-blend-"));
  try {
    const output = join(dir, "preview.glb");
    execFileSync(
      process.env.BLENDER ??
        (process.platform === "darwin" ? "/Applications/Blender.app/Contents/MacOS/Blender" : "blender"),
      [
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        source,
        "--python-exit-code",
        "1",
        "--python-expr",
        "import bpy,sys; assert 'FINISHED' in bpy.ops.export_scene.gltf(filepath=sys.argv[-1],export_format='GLB',export_animations=True)",
        "--",
        output,
      ],
      { timeout: 180000, stdio: ["ignore", "ignore", "inherit"] },
    );
    if (hash() !== sum) throw new Error("The source changed during export");
    copyFileSync(output, target, constants.COPYFILE_EXCL);
    return JSON.stringify([
      { type: "scene", file: basename(source) },
      { type: "resource", file: basename(target) },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
