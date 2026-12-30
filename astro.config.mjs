import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base: "/ui-assets",
  srcDir: "./frontend/src",
  outDir: "./frontend/dist",
  build: { inlineStylesheets: "never" },
  vite: { plugins: [tailwindcss()] },
});
