import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export default defineConfig({
  root: at("page"),
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "ludic-notices",
      generateBundle() {
        const base = at("node_modules/ludic-canvas/");
        const files = [
          "LICENSE",
          "THIRD_PARTY_NOTICES.md",
          ...readdirSync(base + "licenses")
            .sort()
            .map((name) => "licenses/" + name),
        ];
        this.emitFile({
          type: "asset",
          fileName: "LUDIC_LICENSE.txt",
          source: files.map((f) => f + "\n" + readFileSync(base + f, "utf8")).join("\n\n"),
        });
      },
    },
  ],
  resolve: { alias: { "@": at("page") } },
  build: { outDir: at("dist/page"), emptyOutDir: true },
});
