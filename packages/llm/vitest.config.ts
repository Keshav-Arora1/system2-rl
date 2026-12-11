import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "llm",
    environment: "node",
    include: ["test/**/*.test.ts"],
    exclude: ["test/live/**"],
    testTimeout: 30_000,
  },
});
