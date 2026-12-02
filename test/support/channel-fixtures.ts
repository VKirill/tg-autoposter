import type { Chat, ChatMember, Update, User } from "grammy/types";

import type { WebhookServerApp } from "../../src/apps/webhook-server.js";
import type { BotRightName } from "../../src/modules/channels/models/channel-rights.js";
import type { FakeBot, FakeBotApi } from "./fake-bot-api.js";
import { callbackQuery, myChatMember, privateText } from "./updates.js";

/** A running hosted instance and its fake Telegram. */
export interface ChannelTestEnv {
  readonly fake: FakeBotApi;
  readonly app: WebhookServerApp;
  readonly primary: FakeBot;
}

export function botUser(bot: FakeBot): User {
  return { id: bot.id, is_bot: true, first_name: bot.firstName, username: bot.username };
}

/** Delivers an update to the bot's webhook on the app; fails on a non-200 answer. */
export async function deliver(env: ChannelTestEnv, bot: FakeBot, update: Update): Promise<void> {
  const response = await env.fake.deliverWebhook(bot.id, update, { baseUrl: env.app.address });
  if (response.status !== 200) throw new Error(`webhook answered ${response.status}`);
}

/** The owner pastes a @BotFather token into the primary bot; returns the tenant bot. */
export async function createTenantWithBot(
  env: ChannelTestEnv,
  owner: User,
  username: string,
): Promise<FakeBot> {
  const bot = env.fake.addBot({ username });
  await deliver(
    env,
    env.primary,
    callbackQuery(owner, "tn|paste", { chatId: owner.id, messageId: 1 }),
  );
  const paste = privateText(owner, bot.token);
  env.fake.rememberMessage(owner.id, paste.message?.message_id ?? 0);
  await deliver(env, env.primary, paste);
  if (!env.fake.webhookOf(bot.id)) throw new Error("tenant bot was not connected");
  return bot;
}

export interface TestChannelInput {
  readonly chatId: number;
  readonly kind: "channel" | "group" | "supergroup" | "forum";
  readonly title?: string;
  readonly rights?: readonly BotRightName[];
  /** Who added the bot. */
  readonly from: User;
  readonly linkedChatId?: number;
  readonly username?: string;
}

export function chatFor(input: Pick<TestChannelInput, "chatId" | "kind" | "title">): Chat {
  const title = input.title ?? `Chat ${input.chatId}`;
  if (input.kind === "channel") return { id: input.chatId, type: "channel", title };
  if (input.kind === "group") return { id: input.chatId, type: "group", title };
  return {
    id: input.chatId,
    type: "supergroup",
    title,
    ...(input.kind === "forum" ? { is_forum: true } : {}),
  } as Chat;
}

/** Sets the bot's member record in the fake chat. */
export function setBotMember(
  env: ChannelTestEnv,
  bot: FakeBot,
  chatId: number,
  status: string,
  rights: readonly BotRightName[] = [],
): void {
  env.fake.setMember(chatId, {
    status,
    user: botUser(bot),
    ...Object.fromEntries(rights.map((right) => [right, true])),
  } as unknown as ChatMember);
}

/** Creates the chat in the fake and sends the `my_chat_member` "bot became admin" update. */
export async function connectTestChannel(
  env: ChannelTestEnv,
  bot: FakeBot,
  input: TestChannelInput,
): Promise<Chat> {
  const chat = chatFor(input);
  env.fake.addChat({
    id: input.chatId,
    type: chat.type,
    title: input.title ?? `Chat ${input.chatId}`,
    ...(input.username ? { username: input.username } : {}),
    ...(input.kind === "forum" ? { isForum: true } : {}),
    ...(input.linkedChatId !== undefined ? { linkedChatId: input.linkedChatId } : {}),
  });
  setBotMember(env, bot, input.chatId, "administrator", input.rights ?? []);
  await deliver(
    env,
    bot,
    myChatMember({
      chat,
      from: input.from,
      oldStatus: "left",
      newStatus: "administrator",
      botUser: botUser(bot),
    }),
  );
  return chat;
}

export async function sendPrivateMessage(
  env: ChannelTestEnv,
  bot: FakeBot,
  user: User,
  text: string,
): Promise<void> {
  await deliver(env, bot, privateText(user, text));
}

/** Presses an inline button on a message in the user's private chat. */
export async function pressButton(
  env: ChannelTestEnv,
  bot: FakeBot,
  user: User,
  data: string,
): Promise<void> {
  await deliver(env, bot, callbackQuery(user, data, { chatId: user.id, messageId: 1 }));
}

/** Texts the bot sent or edited for this user, oldest first. */
export function botTexts(env: ChannelTestEnv, bot: FakeBot, user: User): string[] {
  return env.fake
    .calls({ botId: bot.id })
    .filter(
      (call) =>
        (call.method === "sendMessage" || call.method === "editMessageText") &&
        Number(call.params.chat_id) === user.id,
    )
    .map((call) => String(call.params.text));
}

/** Callback data of every inline button in the bot's last message or edit for the user. */
export function lastButtons(env: ChannelTestEnv, bot: FakeBot, user: User): string[] {
  const last = env.fake
    .calls({ botId: bot.id })
    .filter(
      (call) =>
        (call.method === "sendMessage" || call.method === "editMessageText") &&
        Number(call.params.chat_id) === user.id,
    )
    .at(-1);
  const markup = (last?.params.reply_markup ?? {}) as {
    inline_keyboard?: { callback_data?: string }[][];
  };
  return (markup.inline_keyboard ?? [])
    .flat()
    .flatMap((b) => (b.callback_data ? [b.callback_data] : []));
}
