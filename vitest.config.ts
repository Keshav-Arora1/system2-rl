import { defineConfig } from "vitest/config";

// Each package/app is its own Vitest project (see its vitest.config.ts).
export default defineConfig({
  test: {
    projects: ["packages/*", "apps/*"],
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**", "apps/*/src/**"],
      exclude: ["**/*.d.ts", "apps/web/src/main.tsx"],
      reporter: ["text-summary", "html"],
    },
  },
});
