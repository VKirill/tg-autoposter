import { defineConfig } from "vitest/config";

/** Tests are quiet by default; `LOG_LEVEL=debug pnpm test` shows application logs. */
const env = { LOG_LEVEL: process.env.LOG_LEVEL ?? "silent" };

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: [
            "src/**/*.test.ts",
            "scripts/**/*.test.ts",
            "test/architecture-boundaries.test.ts",
            "test/deploy-docs.test.ts",
            "test/docs-links.test.ts",
            "test/env-docs.test.ts",
            "test/navigation-guards.test.ts",
            "test/self-host-package.test.ts",
          ],
          environment: "node",
          env,
        },
      },
      {
        test: {
          name: "integration",
          include: ["test/**/*.test.ts"],
          exclude: [
            "test/architecture-boundaries.test.ts",
            "test/deploy-docs.test.ts",
            "test/docs-links.test.ts",
            "test/env-docs.test.ts",
            "test/navigation-guards.test.ts",
            "test/self-host-package.test.ts",
          ],
          environment: "node",
          env,
          globalSetup: ["test/setup/services.ts"],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
