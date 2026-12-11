import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      // "server-only" throws outside Next's server bundle; tests run on the server anyway.
      "server-only": path.resolve(__dirname, "tests/support/empty.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    env: {
      NODE_ENV: "test",
      APP_URL: "http://localhost:3000",
      SESSION_SECRET: "test-session-secret-that-is-long-enough-123",
      DATA_ENCRYPTION_KEY: "test-encryption-key-that-is-long-enough-456",
      DEV_TOOLS: "1",
    },
  },
});
