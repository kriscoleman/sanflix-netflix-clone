import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base: "/ui-assets",
  build: { inlineStylesheets: "never" },
  vite: { plugins: [tailwindcss()] },
});
