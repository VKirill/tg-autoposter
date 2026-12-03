import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

import { createFakeBotApi } from "../../test/support/fake-bot-api.js";
import { loadBotToken, type LoadBot } from "./seed.js";

function integerArg(value: string | undefined, name: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0)
    throw new Error(`${name} must be a positive integer`);
  return parsed;
}

async function main(): Promise<void> {
  const port = integerArg(process.argv[2], "fake Bot API port");
  const controlPort = integerArg(process.argv[3], "fake Bot API control port");
  const botsFile = process.argv[4];
  if (!botsFile) throw new Error("bots.json path is required");

  const fake = await createFakeBotApi({ mode: "fast", port });
  const bots = JSON.parse(await readFile(botsFile, "utf8")) as LoadBot[];
  for (const bot of bots) {
    const index = bot.telegramBotId - 7_000_000_000;
    fake.addBot({
      username: `load_bot_${index}`,
      token: loadBotToken(bot.telegramBotId),
    });
    fake.addChat({ id: bot.chatId, type: "channel", title: `Load channel ${index}` });
  }

  const control = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/stats") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(fake.fastStats()));
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not_found" }));
  });
  await new Promise<void>((resolve, reject) => {
    control.once("error", reject);
    control.listen(controlPort, "127.0.0.1", () => resolve());
  });

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    control.close();
    void fake.close().finally(() => process.exit(0));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  console.log(`fake Bot API ready on ${fake.url}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
