import { defineConfig } from "vitest/config";

// Separate from vite.config.ts so tests do not start the dev-server API.
export default defineConfig({
  test: { include: ["src/**/*.test.ts"] },
});
