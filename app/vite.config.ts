import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// GitHub Pages serves a project site from /<repo>/, so built asset URLs need that
// prefix. The dev server stays at "/". Override with BASE_PATH (e.g. "/" for a
// custom domain).
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, ".", "");
  return {
    base: env.BASE_PATH ?? (command === "build" ? "/bitcoin-playground/" : "/"),
    plugins: [react()],
  };
});
