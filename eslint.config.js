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

/** Folders allowed inside a module layer, e.g. `handlers/menus/` is depth 2. */
const MAX_LAYER_DEPTH = 4;

/**
 * From a file `depth` folders below `src/modules/<a>/`, another module is
 * `"../".repeat(depth + 1) + "<b>/..."`. Relative patterns match the import
 * specifier as written, so each depth needs its own patterns.
 */
function crossModuleFromDepth(depth) {
  const up = "../".repeat(depth + 1);
  return {
    group: CROSS_MODULE_INTERNALS.flatMap((layer) => [
      `${up}*/${layer}`,
      `${up}*/${layer}/**`,
    ]).concat([`${up}*/schema`, `${up}*/schema.js`]),
    message: "Import another module only through its public index.ts (no deep imports).",
  };
}

/** From `src/modules/<a>/index.ts` or `schema.ts`, another module is `../<b>/...`. */
const deepImportFromModuleRoot = {
  group: CROSS_MODULE_INTERNALS.flatMap((layer) => [`../*/${layer}`, `../*/${layer}/**`]).concat([
    "../*/schema",
    "../*/schema.js",
  ]),
  message: "Import another module only through its public index.ts (no deep imports).",
};

/** From `handlers/` or `routes/` at `depth`, the module's repositories are `"../".repeat(depth) + "repositories"`. */
function noLayerSkipFromDepth(depth) {
  const up = "../".repeat(depth);
  return {
    group: [`${up}repositories`, `${up}repositories/**`],
    message: "handlers/ and routes/ must go through services/, not repositories/.",
  };
}

function pureModelsFromDepth(depth) {
  const up = "../".repeat(depth);
  return {
    group: [
      `${up}services`,
      `${up}services/**`,
      `${up}repositories`,
      `${up}repositories/**`,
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
}

const HAS_LETTERS = "/[A-Za-zА-Яа-яЁё]/";
const USER_TEXT_MESSAGE =
  "User-facing text must come from ctx.t()/i18n.t() and locales/<lang>/<area>.ftl.";

const userTextRules = {
  "no-restricted-syntax": [
    "error",
    {
      selector: `CallExpression[callee.property.name=/^(reply|editMessageText|editMessageCaption|sendMessage|answerCallbackQuery)$/] > Literal[value=${HAS_LETTERS}]`,
      message: USER_TEXT_MESSAGE,
    },
    {
      selector: `CallExpression[callee.property.name=/^(text|url)$/] > Literal:nth-child(1)[value=${HAS_LETTERS}]`,
      message: USER_TEXT_MESSAGE,
    },
    {
      selector: `CallExpression[callee.property.name=/^(reply|editMessageText|editMessageCaption|sendMessage|answerCallbackQuery)$/] > TemplateLiteral:has(TemplateElement[value.cooked=${HAS_LETTERS}])`,
      message: USER_TEXT_MESSAGE,
    },
    {
      selector: `CallExpression[callee.property.name=/^(text|url)$/] > TemplateLiteral:nth-child(1):has(TemplateElement[value.cooked=${HAS_LETTERS}])`,
      message: USER_TEXT_MESSAGE,
    },
    {
      selector: `CallExpression[callee.property.name='answerCallbackQuery'] Property[key.name='text'] > Literal[value=${HAS_LETTERS}]`,
      message: USER_TEXT_MESSAGE,
    },
  ],
};

/** The schema barrel may re-export module schemas and nothing else from modules/. */
const schemaBarrelBoundary = {
  regex: "(^|/)modules(/(?![a-z0-9-]+/schema\\.js$).*)?$",
  message: "The schema barrel may re-export only ../../modules/<name>/schema.js.",
};

/** Config blocks for every allowed nesting depth inside a module layer. */
function moduleLayerBlocks() {
  const blocks = [];
  for (let depth = 1; depth <= MAX_LAYER_DEPTH; depth += 1) {
    const nested = "*/".repeat(depth - 1);
    blocks.push(
      {
        files: [`src/modules/*/${"*/".repeat(depth)}*.ts`],
        rules: { "no-restricted-imports": ["error", { patterns: [crossModuleFromDepth(depth)] }] },
      },
      {
        files: [`src/modules/*/handlers/${nested}*.ts`, `src/modules/*/routes/${nested}*.ts`],
        rules: {
          "no-restricted-imports": [
            "error",
            { patterns: [crossModuleFromDepth(depth), noLayerSkipFromDepth(depth)] },
          ],
        },
      },
      {
        files: [`src/modules/*/models/${nested}*.ts`],
        rules: {
          "no-restricted-imports": [
            "error",
            { patterns: [crossModuleFromDepth(depth), pureModelsFromDepth(depth)] },
          ],
        },
      },
    );
  }
  blocks.push({
    files: [`src/modules/*/${"*/".repeat(MAX_LAYER_DEPTH + 1)}**/*.ts`],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Program",
          message: "Module layers may nest at most 4 folders deep (architecture boundaries).",
        },
      ],
    },
  });
  return blocks;
}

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
    files: ["scripts/**/*.ts"],
    rules: { "no-console": "off" },
  },
  {
    files: ["src/infrastructure/**/*.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [infrastructureBoundary] }] },
  },
  {
    // Later flat-config blocks replace earlier options of the same rule.
    files: ["src/infrastructure/db/schema.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [schemaBarrelBoundary] }] },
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
    files: [
      "src/modules/*/handlers/**/*.ts",
      "src/modules/*/jobs/**/*.ts",
      "src/modules/*/services/**/*.ts",
    ],
    rules: userTextRules,
  },
  ...moduleLayerBlocks(),
  {
    files: ["**/*.test.ts", "test/**/*.ts"],
    rules: { "no-console": "off" },
  },
);
