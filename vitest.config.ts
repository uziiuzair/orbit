import { defineConfig } from "vitest/config"

export default defineConfig({
  // The web tsconfig preserves JSX for Next; tests that render a component compile it here.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/web/lib/**/*.test.ts"],
  },
})
