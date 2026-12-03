import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const eslint = new ESLint({ cwd: root });

/** Lints `code` as if it were the file at `filePath` (relative to the project root). */
async function restrictedImports(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? [])
    .filter((message) => message.ruleId === "no-restricted-imports")
    .map((message) => message.message);
}

/** Messages of `no-restricted-syntax` (used for the nesting-depth cap). */
async function restrictedSyntax(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? [])
    .filter((message) => message.ruleId === "no-restricted-syntax")
    .map((message) => message.message);
}

// The first lint call loads the ESLint config and parsers; under machine load it exceeds 5 s.
describe("architecture boundaries", { timeout: 30_000 }, () => {
  it("rejects infrastructure → modules (fixture)", async () => {
    const fixture = await readFile(
      new URL("./fixtures/boundaries/bad-import.ts", import.meta.url),
      "utf8",
    );
    const errors = await restrictedImports(fixture, "src/infrastructure/telegram/bad-import.ts");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/infrastructure\/ must not depend on modules\//);
  });

  it("rejects deep imports into another module", async () => {
    const code = `import { channelRepository } from "../../channels/repositories/channel-repository.js";\nexport const x = channelRepository;\n`;
    const errors = await restrictedImports(code, "src/modules/posts/services/schedule-service.ts");
    expect(errors[0]).toMatch(/public index\.ts/);
  });

  it("rejects handlers skipping the service layer", async () => {
    const code = `import { postRepository } from "../repositories/post-repository.js";\nexport const x = postRepository;\n`;
    const errors = await restrictedImports(code, "src/modules/posts/handlers/new-post.ts");
    expect(errors[0]).toMatch(/must go through services/);
  });

  it("keeps models free of grammY, Drizzle and BullMQ", async () => {
    const code = `import { Bot } from "grammy";\nexport const x = Bot;\n`;
    const errors = await restrictedImports(code, "src/modules/posts/models/post.ts");
    expect(errors[0]).toMatch(/models\/ hold business rules only/);
  });

  it("rejects apps importing module internals", async () => {
    const code = `import { postService } from "../modules/posts/services/post-service.js";\nexport const x = postService;\n`;
    const errors = await restrictedImports(code, "src/apps/webhook-server.ts");
    expect(errors[0]).toMatch(/public index\.ts/);
  });

  it("allows public module APIs and same-module layers", async () => {
    const publicApi = `import { channels } from "../../channels/index.js";\nexport const x = channels;\n`;
    expect(
      await restrictedImports(publicApi, "src/modules/posts/services/schedule-service.ts"),
    ).toEqual([]);

    const sameModule = `import { postRepository } from "../repositories/post-repository.js";\nexport const x = postRepository;\n`;
    expect(
      await restrictedImports(sameModule, "src/modules/posts/services/post-service.ts"),
    ).toEqual([]);

    const appWiring = `import { posts } from "../modules/posts/index.js";\nexport const x = posts;\n`;
    expect(await restrictedImports(appWiring, "src/apps/webhook-server.ts")).toEqual([]);
  });

  describe("nested folders inside a module layer", () => {
    const nestedHandler = "src/modules/posts/handlers/menus/foo.ts";

    it("rejects deep imports into another module from a nested folder", async () => {
      const code = `import { x } from "../../../channels/services/x.js";\nexport const y = x;\n`;
      const errors = await restrictedImports(code, nestedHandler);
      expect(errors[0]).toMatch(/public index\.ts/);
    });

    it("rejects a nested handler skipping the service layer", async () => {
      const code = `import { postRepository } from "../../repositories/post-repository.js";\nexport const x = postRepository;\n`;
      const errors = await restrictedImports(code, nestedHandler);
      expect(errors[0]).toMatch(/must go through services/);
    });

    it("allows a nested handler to use its own services", async () => {
      const code = `import { postService } from "../../services/post-service.js";\nexport const x = postService;\n`;
      expect(await restrictedImports(code, nestedHandler)).toEqual([]);
    });

    it("keeps nested models pure", async () => {
      const code = `import { x } from "../../services/x.js";\nexport const y = x;\n`;
      const errors = await restrictedImports(code, "src/modules/posts/models/rules/limits.ts");
      expect(errors[0]).toMatch(/models\/ hold business rules only/);
    });

    it("rejects files nested deeper than 4 folders", async () => {
      const errors = await restrictedSyntax(
        "export const x = 1;\n",
        "src/modules/posts/handlers/a/b/c/d/e.ts",
      );
      expect(errors[0]).toMatch(/at most 4 folders/);
      expect(
        await restrictedSyntax("export const x = 1;\n", "src/modules/posts/handlers/a/b/c/e.ts"),
      ).toEqual([]);
    });
  });

  describe("schema barrel", () => {
    it("allows re-exporting a module schema", async () => {
      const code = `export * from "../../modules/tenants/schema.js";\n`;
      expect(await restrictedImports(code, "src/infrastructure/db/schema.ts")).toEqual([]);
    });

    it("rejects re-exporting anything else from a module", async () => {
      const code = `export * from "../../modules/tenants/index.js";\n`;
      const errors = await restrictedImports(code, "src/infrastructure/db/schema.ts");
      expect(errors[0]).toMatch(/schema barrel/);
    });

    it("keeps other infrastructure files away from module schemas", async () => {
      const code = `import { bots } from "../../modules/tenants/schema.js";\nexport const x = bots;\n`;
      const errors = await restrictedImports(code, "src/infrastructure/db/client.ts");
      expect(errors[0]).toMatch(/infrastructure\/ must not depend on modules\//);
    });
  });
});
