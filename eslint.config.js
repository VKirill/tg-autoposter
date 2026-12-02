// @ts-check
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * Architecture boundaries from the project architecture guide, enforced with
 * `no-restricted-imports`. Patterns match the import specifier as written, so
 * they cover relative imports such as `../../modules/posts`.
 */
const CROSS_MODULE_INTERNALS = ["services", "repositories", "models", "handlers", "routes", "jobs"];

const infrastructureBoundary = {
  group: ["**/modules", "**/modules/**"],
  message: "infrastructure/ must not depend on modules/ (architecture dependency rules).",
};

const appsBoundary = {
  group: CROSS_MODULE_INTERNALS.flatMap((layer) => [
    `**/modules/*/${layer}`,
    `**/modules/*/${layer}/**`,
  ]).concat(["**/modules/*/schema", "**/modules/*/schema.js"]),
  message: "apps/ may use a module only through its public index.ts.",
};

/** From `src/modules/<a>/<layer>/file.ts`, another module is `../../<b>/...`. */
const deepImportFromLayer = {
  group: CROSS_MODULE_INTERNALS.flatMap((layer) => [
    `../../*/${layer}`,
    `../../*/${layer}/**`,
  ]).concat(["../../*/schema", "../../*/schema.js"]),
  message: "Import another module only through its public index.ts (no deep imports).",
};

/** From `src/modules/<a>/index.ts` or `schema.ts`, another module is `../<b>/...`. */
const deepImportFromModuleRoot = {
  group: CROSS_MODULE_INTERNALS.flatMap((layer) => [`../*/${layer}`, `../*/${layer}/**`]).concat([
    "../*/schema",
    "../*/schema.js",
  ]),
  message: "Import another module only through its public index.ts (no deep imports).",
};

const noLayerSkip = {
  group: ["../repositories", "../repositories/**"],
  message: "handlers/ and routes/ must go through services/, not repositories/.",
};

const pureModels = {
  group: [
    "../services",
    "../services/**",
    "../repositories",
    "../repositories/**",
    "grammy",
    "grammy/**",
    "drizzle-orm",
    "drizzle-orm/**",
    "bullmq",
    "**/infrastructure/**",
  ],
  message:
    "models/ hold business rules only: no services, repositories, grammY, Drizzle, BullMQ or infrastructure.",
};

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "coverage/**",
      "node_modules/**",
      "drizzle/**",
      ".ai-factory/**",
      ".claude/**",
      ".bb/**",
      "tmp/**",
      // Deliberately violating fixture, linted only by test/architecture-boundaries.test.ts.
      "test/fixtures/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: { ...globals.node },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
      "no-console": "error",
    },
  },
  {
    files: ["src/infrastructure/**/*.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [infrastructureBoundary] }] },
  },
  {
    files: ["src/shared/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/modules", "**/modules/**"],
              message: "shared/ must not depend on modules/.",
            },
            {
              group: ["**/infrastructure/**"],
              message: "shared/ holds generic helpers only; no infrastructure.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/apps/**/*.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [appsBoundary] }] },
  },
  {
    files: ["src/modules/*/*.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [deepImportFromModuleRoot] }] },
  },
  {
    files: ["src/modules/*/*/**/*.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [deepImportFromLayer] }] },
  },
  {
    files: ["src/modules/*/handlers/**/*.ts", "src/modules/*/routes/**/*.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [deepImportFromLayer, noLayerSkip] }] },
  },
  {
    files: ["src/modules/*/models/**/*.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [deepImportFromLayer, pureModels] }] },
  },
  {
    files: ["**/*.test.ts", "test/**/*.ts"],
    rules: { "no-console": "off" },
  },
);
