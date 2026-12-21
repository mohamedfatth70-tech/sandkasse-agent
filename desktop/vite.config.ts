import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import autoprefixer from "autoprefixer";
import tailwindcss from "tailwindcss";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: here,
  base: "./",
  plugins: [react()],
  css: { postcss: { plugins: [tailwindcss({ config: path.join(here, "tailwind.config.cjs") }), autoprefixer()] } },
  build: { outDir: path.join(here, "..", "dist-ui"), emptyOutDir: true, sourcemap: false },
  server: { port: 5173, strictPort: true },
});
