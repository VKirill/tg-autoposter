# Examples

Code is TypeScript for grammY on Node.js. Patterns come from the sources in `GUIDE.md`; project-specific names (`loadBot`, `publishQueue`, `posts`) are placeholders for this codebase.

## Per-tenant webhook routing

```ts
import express from "express";
import { Bot, webhookCallback } from "grammy";
import { autoRetry } from "@grammyjs/auto-retry";

const bots = new Map<string, Bot>();

async function getBot(botId: string): Promise<Bot | undefined> {
  const cached = bots.get(botId);
  if (cached) return cached;
  const tenant = await loadBot(botId); // decrypts token; never logs it
  if (!tenant) return undefined;
  const bot = new Bot(tenant.token, { botInfo: tenant.botInfo });
  bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 30 }));
  registerHandlers(bot); // handlers only write to DB and enqueue jobs
  bots.set(botId, bot);
  return bot;
}

const app = express();
app.use(express.json());
app.post("/webhook/:botId", async (req, res, next) => {
  const bot = await getBot(req.params.botId);
  if (!bot) return res.sendStatus(404);
  // secretToken makes grammY reject requests without the matching header
  return webhookCallback(bot, "express", { secretToken: await webhookSecret(req.params.botId) })(req, res, next);
});
```

Register the webhook once per tenant bot:

```ts
await bot.api.setWebhook(`https://example.com/webhook/${botId}`, {
  secret_token: secret,
  allowed_updates: ["message", "callback_query", "my_chat_member", "chat_join_request", "channel_post", "managed_bot"],
});
```

## Idempotent publish job (BullMQ worker)

```ts
new Worker<{ postId: string }>("publish", async (job) => {
  const post = await posts.get(job.data.postId);
  if (!post || post.status !== "scheduled") return;          // cancelled or done
  if (post.messageIds.length > 0) return;                     // already sent by a previous attempt
  const api = (await getBot(post.botId))!.api;
  const sent = await sendPostContent(api, post);              // copyMessage / sendMediaGroup / sendMessage
  await posts.markPublished(post.id, sent.map((m) => m.message_id)); // same transaction as status change
  if (post.pin) await api.pinChatMessage(post.chatId, sent[0].message_id);
}, { connection }); // ioredis connection with maxRetriesPerRequest: null
```

## Long text with a picture: link preview instead of a caption

```ts
await api.sendMessage(chatId, text /* up to 4096 */, {
  entities,
  link_preview_options: { url: imageUrl, prefer_large_media: true, show_above_text: true },
});
```

## Delete within the 48-hour window, otherwise remind

```ts
const DELETE_WINDOW_MS = 48 * 60 * 60 * 1000;
const deleteAt = publishAt + post.deleteAfterMs;
if (post.deleteAfterMs < DELETE_WINDOW_MS) {
  await queue.add("delete", { postId }, { delay: deleteAt - Date.now(), jobId: `delete:${postId}` });
} else {
  await queue.add("delete-reminder", { postId }, { delay: deleteAt - Date.now(), jobId: `remind:${postId}` });
}
```

## Hidden continuation via callback alert

```ts
bot.callbackQuery(/^reveal:(\d+)$/, async (ctx) => {
  const text = await hiddenText(Number(ctx.match[1]), ctx.from.id); // also records the reveal
  if (text.length <= 200) return ctx.answerCallbackQuery({ text, show_alert: true });
  return ctx.answerCallbackQuery({ url: `https://t.me/${ctx.me.username}?start=reveal_${ctx.match[1]}` });
});
```

## Join request: approve and welcome within 5 minutes

```ts
bot.on("chat_join_request", async (ctx) => {
  const req = ctx.chatJoinRequest;
  await ctx.approveChatJoinRequest(req.from.id);
  await ctx.api.sendMessage(req.user_chat_id, await welcomeText(req.chat.id));
});
```

## Conversation side effects

```ts
async function newPost(conversation: Conversation, ctx: Context) {
  const content = await conversation.waitFor("message");
  const draftId = await conversation.external(() => drafts.create(content.message)); // runs once, not on replay
  const when = await askSchedule(conversation, ctx);
  await conversation.external(() => schedulePost(draftId, when));
}
```

## Stars invoice

```ts
await ctx.api.sendInvoice(ctx.chat!.id, "Subscription: 1 channel, 30 days", "Autoposting for one channel", payload, "XTR",
  [{ label: "30 days", amount: 180 }], { provider_token: "" });

bot.on("pre_checkout_query", (ctx) => ctx.answerPreCheckoutQuery(true)); // within 10 s
bot.on("message:successful_payment", async (ctx) => grantSubscription(ctx.message.successful_payment));
bot.command("paysupport", (ctx) => ctx.reply(paySupportText));
```

## Mini App initData validation (Node crypto)

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

export function validateInitData(initData: string, botToken: string, maxAgeSec = 3600) {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return false;
  params.delete("hash");
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = createHmac("sha256", secret).update(dataCheckString).digest();
  const given = Buffer.from(hash, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  const authDate = Number(params.get("auth_date"));
  return Date.now() / 1000 - authDate < maxAgeSec;
}
```

`HMAC_SHA256(<bot_token>, "WebAppData")` in the docs means key `"WebAppData"`, message `<bot_token>` — as above.

## Managed bot onboarding

```ts
// 1. Service bot: show the button (private chat only)
await ctx.reply("Create your posting bot:", {
  reply_markup: { keyboard: [[{ text: "Create bot", request_managed_bot: { request_id: 1, suggested_name: "My posting bot" } }]], resize_keyboard: true, one_time_keyboard: true },
});

// 2. Receive the managed_bot update, obtain the token, store it encrypted
bot.on("managed_bot", async (ctx) => {
  const { user, bot: created } = ctx.update.managed_bot;
  const token = await ctx.api.raw.getManagedBotToken({ user_id: created.id }); // check grammY supports Bot API 10.x
  await tenants.connectBot(user.id, created, encrypt(token));
});
```
