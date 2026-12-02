import { createInterface } from "node:readline/promises";

async function main(): Promise<void> {
  const { TelegramClient } = await import("teleproto");
  const { StringSession } = await import("teleproto/sessions");
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  const ask = (question: string) => readline.question(question);

  try {
    const idText = process.env.TELEGRAM_API_ID?.trim() || (await ask("TELEGRAM_API_ID: "));
    const apiId = Number(idText);
    const apiHash = process.env.TELEGRAM_API_HASH?.trim() || (await ask("TELEGRAM_API_HASH: "));
    if (!Number.isSafeInteger(apiId) || apiId <= 0 || !/^[0-9a-f]{32}$/.test(apiHash)) {
      throw new Error("valid TELEGRAM_API_ID and TELEGRAM_API_HASH are required");
    }

    const client = new TelegramClient(new StringSession(""), apiId, apiHash, {
      connectionRetries: 3,
    });
    client.setLogLevel("error" as Parameters<typeof client.setLogLevel>[0]);
    await client.start({
      phoneNumber: async () => ask("Phone number: "),
      phoneCode: async () => ask("Login code: "),
      password: async () => ask("2FA password: "),
      onError: (error) => {
        process.stderr.write(`login error: ${error.message}\n`);
        return Promise.resolve(true);
      },
    });
    process.stdout.write(`\nMTPROTO_SESSION=${client.session.save()}\n`);
    process.stdout.write(
      "Store this value in bb env-catalog; never commit or paste it into chats.\n",
    );
    await client.disconnect();
  } finally {
    readline.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown error";
  process.stderr.write(`login error: ${message}\n`);
  process.exitCode = 1;
});
