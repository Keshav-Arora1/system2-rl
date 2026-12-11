import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Live mode calls /api/chat. In development `pnpm s2rl serve` answers it (port 8787);
// in production the Cloudflare Worker in apps/worker does.
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
  build: {
    target: "es2023",
    sourcemap: true,
  },
  optimizeDeps: {
    exclude: ["@relate/relate-wasm"],
  },
});
