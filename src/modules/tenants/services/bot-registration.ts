import type { Api } from "grammy";

import { generateWebhookSecret, hashWebhookSecret } from "../../../infrastructure/crypto/index.js";
import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { ALLOWED_UPDATES, describeTelegramError } from "../../../infrastructure/telegram/index.js";
import { ADMIN_COMMANDS, BOT_COMMANDS } from "../models/bot-commands.js";

export type UpdatesTarget =
  { readonly mode: "webhook"; readonly publicBaseUrl: string } | { readonly mode: "polling" };

export interface UpdatesRegistration {
  readonly webhookSecretHash: string | null;
  readonly webhookUrlSet: string | null;
}

/** `<base>/webhook/<botUuid>/<secret>`; contains the secret, so never log it. */
export function webhookUrlFor(publicBaseUrl: string, botId: string, secret: string): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}/webhook/${botId}/${secret}`;
}

/**
 * Points Telegram at this service: a webhook with a fresh secret, or no
 * webhook in polling mode. Returns what the bot row must store.
 */
export async function registerUpdates(
  api: Api,
  botId: string,
  target: UpdatesTarget,
): Promise<UpdatesRegistration> {
  if (target.mode === "polling") {
    await api.deleteWebhook({ drop_pending_updates: false });
    return { webhookSecretHash: null, webhookUrlSet: null };
  }
  const secret = generateWebhookSecret();
  await api.setWebhook(webhookUrlFor(target.publicBaseUrl, botId, secret), {
    secret_token: secret,
    allowed_updates: [...ALLOWED_UPDATES],
    drop_pending_updates: false,
    max_connections: 40,
  });
  return { webhookSecretHash: hashWebhookSecret(secret), webhookUrlSet: target.publicBaseUrl };
}

type SetMyCommandsOptions = NonNullable<Parameters<Api["setMyCommands"]>[1]>;

export interface ApplyBotCommandsOptions {
  /** Private chats of instance admins; these also get the /admin command. */
  readonly adminChats?: readonly { chatId: number; locale: Locale }[];
}

/**
 * Sets the command list in Russian and the default (English) list. One failed
 * scope is logged and does not stop the others; this never throws.
 */
export async function applyBotCommands(
  api: Api,
  i18n: I18n,
  logger: Logger,
  options: ApplyBotCommandsOptions = {},
): Promise<void> {
  const commandsFor = (locale: Locale, specs = BOT_COMMANDS) =>
    specs.map((spec) => ({
      command: spec.command,
      description: i18n.t(locale, spec.descriptionKey),
    }));
  const attempts: { commands: ReturnType<typeof commandsFor>; options: SetMyCommandsOptions }[] = [
    {
      commands: commandsFor("ru"),
      options: { scope: { type: "all_private_chats" }, language_code: "ru" },
    },
    { commands: commandsFor("en"), options: { scope: { type: "all_private_chats" } } },
  ];
  const seenAdminChats = new Set<number>();
  for (const admin of options.adminChats ?? []) {
    if (seenAdminChats.has(admin.chatId)) continue;
    seenAdminChats.add(admin.chatId);
    attempts.push({
      commands: commandsFor(admin.locale, [...BOT_COMMANDS, ...ADMIN_COMMANDS]),
      options: { scope: { type: "chat", chat_id: admin.chatId } },
    });
  }

  let succeeded = 0;
  for (const attempt of attempts) {
    try {
      await api.setMyCommands(attempt.commands, attempt.options);
      succeeded += 1;
    } catch (error) {
      logger.warn(
        { scope: attempt.options.scope, telegram: describeTelegramError(error) },
        "bot commands not set",
      );
    }
  }
  logger.debug(
    { commands: BOT_COMMANDS.length, scopes: attempts.length, succeeded },
    "bot commands set",
  );
}

/**
 * Sets the admin command list (with /admin) for one instance admin's private chat.
 * At startup Telegram rejects this scope with "chat not found" until the admin has
 * written to the bot, so it is applied again when the admin sends /start.
 * Returns whether Telegram accepted it; never throws.
 */
export async function applyAdminCommands(
  api: Api,
  i18n: I18n,
  logger: Logger,
  admin: { readonly chatId: number; readonly locale: Locale },
): Promise<boolean> {
  const commands = [...BOT_COMMANDS, ...ADMIN_COMMANDS].map((spec) => ({
    command: spec.command,
    description: i18n.t(admin.locale, spec.descriptionKey),
  }));
  const scope = { type: "chat" as const, chat_id: admin.chatId };
  try {
    await api.setMyCommands(commands, { scope });
    logger.info({ scope, locale: admin.locale }, "[FIX] admin commands applied");
    return true;
  } catch (error) {
    logger.warn({ scope, telegram: describeTelegramError(error) }, "[FIX] admin commands not set");
    return false;
  }
}
