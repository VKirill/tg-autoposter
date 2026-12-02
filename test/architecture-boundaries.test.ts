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

describe("architecture boundaries", () => {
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
});
