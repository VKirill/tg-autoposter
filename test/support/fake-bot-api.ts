import { createHash, randomBytes } from "node:crypto";
import { statSync } from "node:fs";

import Fastify, { type FastifyReply } from "fastify";
import type { BotFullInfo, ChatMember, Message, Update } from "grammy/types";

/**
 * In-process fake of the Telegram Bot API. Tests point `TELEGRAM_API_ROOT` at
 * `url`, register bots, chats and members, inject errors and assert on the
 * recorded calls. It never logs request bodies (they may contain tokens).
 */
export interface FakeBot {
  readonly id: number;
  readonly token: string;
  readonly username: string;
  readonly firstName: string;
  readonly canManageBots: boolean;
  readonly managerBotId?: number;
}

export interface FakeChat {
  readonly id: number;
  readonly type: "private" | "group" | "supergroup" | "channel";
  readonly title?: string;
  readonly username?: string;
  readonly isForum?: boolean;
  readonly linkedChatId?: number;
}

export interface FakeUpload {
  readonly field: string;
  readonly fileName: string;
  readonly size: number;
  readonly bytes: Buffer;
}

export interface FakeCall {
  readonly botId: number;
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly files?: readonly FakeUpload[];
  readonly at: number;
}

export interface FakeFileInput {
  readonly content?: Buffer;
  readonly filePath?: string;
  readonly fileUniqueId?: string;
  readonly fileSize?: number;
}

export interface InjectedError {
  readonly method: string;
  readonly botId?: number;
  readonly chatId?: number;
  readonly times?: number;
  readonly errorCode: number;
  readonly description: string;
  readonly retryAfter?: number;
}

export interface WebhookState {
  readonly url: string;
  readonly secretToken: string | undefined;
  readonly allowedUpdates: readonly string[];
}

export interface FakeBotApiFastStats {
  readonly calls: Record<string, number>;
  /** Number of `sendMessage` calls beyond the first for the same bot, chat and text. */
  readonly duplicateSends: number;
  /** Total `sendMessage` calls. */
  readonly sends: number;
}

export interface FakeBotApiOptions {
  /** `record` keeps full request bodies for assertions; `fast` keeps only counters. */
  readonly mode?: "record" | "fast";
  /** Fixed port for stand-alone fakes; tests use the default ephemeral port. */
  readonly port?: number;
}

export interface FakeBotApi {
  /** Value for `TELEGRAM_API_ROOT`. */
  readonly url: string;
  addBot(input: {
    username: string;
    firstName?: string;
    canManageBots?: boolean;
    managerBotId?: number;
    /** Existing-token registrations (load tests); generated when absent. */
    token?: string;
  }): FakeBot;
  botInfo(botId: number): BotFullInfo;
  revokeToken(token: string): void;
  /** Simulates @BotFather `/revoke`: a new token for the same bot; the old one gets 401. */
  issueNewToken(botId: number): string;
  addChat(chat: FakeChat): void;
  setMember(chatId: number, member: ChatMember): void;
  setMemberCount(chatId: number, count: number): void;
  addFile(fileId: string, file: FakeFileInput): void;
  fileDownloadCount(): number;
  injectError(error: InjectedError): void;
  /** The next `times` matching calls are recorded, then the connection is closed without an answer. */
  injectConnectionDrop(drop: {
    method: string;
    botId?: number;
    chatId?: number;
    times?: number;
  }): void;
  setLatency(ms: number): void;
  setWebhookInfo(
    botId: number,
    info: { lastErrorMessage?: string; lastErrorDate?: number; pendingUpdateCount?: number },
  ): void;
  webhookOf(botId: number): WebhookState | undefined;
  enqueueUpdate(botId: number, update: Update): void;
  /** Makes an incoming message (e.g. a user's text) deletable by `deleteMessage`. */
  rememberMessage(chatId: number, messageId: number): void;
  deliverWebhook(botId: number, update: Update, options: { baseUrl: string }): Promise<Response>;
  calls(filter?: { method?: string; botId?: number }): readonly FakeCall[];
  clearCalls(): void;
  /** Fast-mode counters; zeroed in record mode. */
  fastStats(): FakeBotApiFastStats;
  close(): Promise<void>;
}

class ApiError extends Error {
  constructor(
    readonly errorCode: number,
    readonly description: string,
    readonly retryAfter?: number,
  ) {
    super(description);
  }
}

interface BotState {
  bot: FakeBot;
  webhook?: WebhookState;
  webhookInfo: { lastErrorMessage?: string; lastErrorDate?: number; pendingUpdateCount?: number };
  updates: Update[];
}

type Params = Record<string, unknown>;
type StoredFile = {
  readonly filePath: string;
  readonly content?: Buffer;
  readonly fileUniqueId?: string;
  readonly fileSize?: number;
};
const MULTIPART_FILES = Symbol("fake-bot-api-multipart-files");

const SEND_MEDIA_FIELD: Record<string, string> = {
  sendPhoto: "photo",
  sendVideo: "video",
  sendDocument: "document",
  sendAudio: "audio",
  sendAnimation: "animation",
  sendVoice: "voice",
  sendVideoNote: "video_note",
  sendSticker: "sticker",
};

const ALWAYS_TRUE = new Set([
  "setMyCommands",
  "deleteMyCommands",
  "setMySettings",
  "setMyName",
  "setMyDescription",
  "setMyShortDescription",
  "setChatMenuButton",
  "pinChatMessage",
  "unpinChatMessage",
  "unpinAllChatMessages",
  "answerCallbackQuery",
  "approveChatJoinRequest",
  "declineChatJoinRequest",
  "sendChatAction",
  "setMessageReaction",
  "deleteMessages",
  "leaveChat",
]);

function generateToken(botId: number): string {
  return `${botId}:${randomBytes(27).toString("base64url")}`;
}

/** Replaces `attach://<part>` strings (also inside arrays such as `media`) with the upload. */
function resolveAttachments(
  value: unknown,
  uploads: ReadonlyMap<string, { fileName: string; size: number }>,
): unknown {
  if (typeof value === "string" && value.startsWith("attach://")) {
    return uploads.get(value.slice("attach://".length)) ?? value;
  }
  if (Array.isArray(value)) return value.map((item) => resolveAttachments(item, uploads));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolveAttachments(item, uploads)]),
    );
  }
  return value;
}

function tryJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * Real Telegram rejects a `request_chat` button that sets bot rights without
 * user rights, or user rights that are not a superset of the bot rights.
 */
function rejectInvalidChatRequest(params: Params): void {
  const markup =
    typeof params.reply_markup === "string" ? tryJson(params.reply_markup) : params.reply_markup;
  const keyboard = (markup as { keyboard?: unknown } | undefined)?.keyboard;
  if (!Array.isArray(keyboard)) return;
  for (const button of keyboard.flat() as { request_chat?: Params }[]) {
    const request = button?.request_chat;
    const botRights = request?.bot_administrator_rights as Record<string, boolean> | undefined;
    if (!botRights) continue;
    const userRights = request?.user_administrator_rights as Record<string, boolean> | undefined;
    const covered = Object.entries(botRights).every(([right, on]) => !on || userRights?.[right]);
    if (!userRights || !covered) throw new ApiError(400, "Bad Request: USER_RIGHTS_MISSING");
  }
}

/** Starts the fake in the default record mode; kept for the existing test harness. */
export function startFakeBotApi(): Promise<FakeBotApi> {
  return createFakeBotApi();
}

export async function createFakeBotApi(options: FakeBotApiOptions = {}): Promise<FakeBotApi> {
  const fast = options.mode === "fast";
  const server = Fastify({ logger: false, bodyLimit: 60 * 1024 * 1024 });
  const bots = new Map<number, BotState>();
  const tokens = new Map<string, number>();
  const revoked = new Set<string>();
  const chats = new Map<number, FakeChat>();
  const members = new Map<string, ChatMember>();
  const memberCounts = new Map<number, number>();
  const files = new Map<string, StoredFile>();
  const filesByPath = new Map<string, Buffer>();
  const messageCounters = new Map<number, number>();
  const sentMessages = new Map<number, Set<number>>();
  const errors: { error: InjectedError; remaining: number }[] = [];
  const drops: { method: string; botId?: number; chatId?: number; remaining: number }[] = [];
  let latencyMs = 0;
  let recorded: FakeCall[] = [];
  const fastCalls = new Map<string, number>();
  const fastSendTexts = new Map<string, number>();
  let fastSends = 0;
  let fastDuplicateSends = 0;
  let fileDownloads = 0;
  let nextBotId = 7_000_000_001;
  let fileCounter = 0;

  function state(botId: number): BotState {
    const entry = bots.get(botId);
    if (!entry) throw new Error(`fake bot ${botId} is not registered`);
    return entry;
  }

  function botUser(bot: FakeBot) {
    return { id: bot.id, is_bot: true as const, first_name: bot.firstName, username: bot.username };
  }

  function info(bot: FakeBot): BotFullInfo {
    return {
      ...botUser(bot),
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_guest_queries: false,
      supports_inline_queries: false,
      needs_inline_query_location: false,
      can_connect_to_business: false,
      has_main_web_app: false,
      has_topics_enabled: false,
      allows_users_to_create_topics: false,
      has_topic_sidebar: false,
      can_manage_bots: bot.canManageBots,
      supports_join_request_queries: false,
    } as BotFullInfo;
  }

  function chatOf(chatId: number) {
    const chat = chats.get(chatId);
    if (chat) {
      return {
        id: chat.id,
        type: chat.type,
        ...(chat.title ? { title: chat.title } : {}),
        ...(chat.username ? { username: chat.username } : {}),
        ...(chat.isForum ? { is_forum: true } : {}),
      };
    }
    return chatId > 0
      ? { id: chatId, type: "private" as const, first_name: "User" }
      : { id: chatId, type: "supergroup" as const, title: "Chat" };
  }

  function nextMessageId(chatId: number): number {
    const next = (messageCounters.get(chatId) ?? 0) + 1;
    messageCounters.set(chatId, next);
    const sent = sentMessages.get(chatId) ?? new Set<number>();
    sent.add(next);
    sentMessages.set(chatId, sent);
    return next;
  }

  function fakeFile(_kind: string) {
    fileCounter += 1;
    return {
      file_id: `up-${fileCounter}`,
      file_unique_id: `upu-${fileCounter}`,
    };
  }

  /** Fast mode keeps counters only; request bodies never reach memory beyond the current call. */
  function countFastCall(botId: number, method: string, params: Params): void {
    fastCalls.set(method, (fastCalls.get(method) ?? 0) + 1);
    if (method !== "sendMessage") return;
    fastSends += 1;
    const text = typeof params.text === "string" ? params.text : "";
    const textHash = createHash("sha1").update(text, "utf8").digest("hex");
    const key = `${botId}:${String(params.chat_id)}:${textHash}`;
    const count = (fastSendTexts.get(key) ?? 0) + 1;
    fastSendTexts.set(key, count);
    if (count > 1) fastDuplicateSends += 1;
  }

  function message(bot: FakeBot, params: Params, method: string): Message {
    const chatId = Number(params.chat_id);
    const base: Record<string, unknown> = {
      message_id: nextMessageId(chatId),
      date: Math.floor(Date.now() / 1000),
      chat: chatOf(chatId),
      from: botUser(bot),
    };
    if (typeof params.text === "string") base.text = params.text;
    if (typeof params.caption === "string") base.caption = params.caption;
    if (params.message_thread_id !== undefined) base.message_thread_id = params.message_thread_id;
    if (params.reply_markup !== undefined) base.reply_markup = params.reply_markup;
    const field = SEND_MEDIA_FIELD[method];
    const sentFile = field ? params[field] : undefined;
    const parts =
      typeof sentFile === "string"
        ? { file_id: sentFile, file_unique_id: `uniq-${sentFile}` }
        : field
          ? fakeFile(field)
          : null;
    if (field === "photo" && parts) {
      base.photo = [{ ...parts, width: 1280, height: 720 }];
    } else if (field && parts) {
      base[field] = { ...parts };
    }
    return base as unknown as Message;
  }

  function editedMessage(bot: FakeBot, params: Params): Message | true {
    if (params.inline_message_id !== undefined) return true;
    const chatId = Number(params.chat_id);
    return {
      message_id: Number(params.message_id),
      date: Math.floor(Date.now() / 1000),
      edit_date: Math.floor(Date.now() / 1000),
      chat: chatOf(chatId),
      from: botUser(bot),
      ...(typeof params.text === "string" ? { text: params.text } : {}),
      ...(typeof params.caption === "string" ? { caption: params.caption } : {}),
    } as unknown as Message;
  }

  async function handle(bot: FakeBot, method: string, params: Params): Promise<unknown> {
    const entry = state(bot.id);
    if (ALWAYS_TRUE.has(method)) return true;
    rejectInvalidChatRequest(params);
    if (method in SEND_MEDIA_FIELD || method === "sendMessage" || method === "copyMessage") {
      return method === "copyMessage"
        ? { message_id: message(bot, params, method).message_id }
        : message(bot, params, method);
    }
    switch (method) {
      case "getMe":
        return info(bot);
      case "sendRichMessage":
      case "sendPoll":
      case "sendLocation":
      case "sendContact":
      case "sendDice":
      case "forwardMessage":
        return message(bot, params, method);
      case "sendMediaGroup": {
        const media = Array.isArray(params.media) ? (params.media as Params[]) : [];
        return media.map((item) => {
          const methodName = item.type === "photo" ? "sendPhoto" : "sendVideo";
          const field = methodName === "sendPhoto" ? "photo" : "video";
          return message(
            bot,
            { ...params, caption: item.caption, [field]: item.media },
            methodName,
          );
        });
      }
      case "copyMessages":
      case "forwardMessages": {
        const ids = Array.isArray(params.message_ids) ? params.message_ids : [];
        return ids.map(() => ({ message_id: nextMessageId(Number(params.chat_id)) }));
      }
      case "editMessageText":
      case "editMessageCaption":
      case "editMessageMedia":
      case "editMessageReplyMarkup":
        return editedMessage(bot, params);
      case "deleteMessage": {
        const sent = sentMessages.get(Number(params.chat_id));
        const id = Number(params.message_id);
        if (!sent?.has(id)) throw new ApiError(400, "Bad Request: message to delete not found");
        sent.delete(id);
        return true;
      }
      case "setWebhook":
        entry.webhook = {
          url: String(params.url ?? ""),
          secretToken: typeof params.secret_token === "string" ? params.secret_token : undefined,
          allowedUpdates: Array.isArray(params.allowed_updates)
            ? (params.allowed_updates as string[])
            : [],
        };
        return true;
      case "deleteWebhook":
        delete entry.webhook;
        return true;
      case "getWebhookInfo":
        return {
          url: entry.webhook?.url ?? "",
          has_custom_certificate: false,
          pending_update_count: entry.webhookInfo.pendingUpdateCount ?? 0,
          ...(entry.webhook ? { allowed_updates: entry.webhook.allowedUpdates } : {}),
          ...(entry.webhookInfo.lastErrorMessage
            ? {
                last_error_message: entry.webhookInfo.lastErrorMessage,
                last_error_date: entry.webhookInfo.lastErrorDate ?? Math.floor(Date.now() / 1000),
              }
            : {}),
        };
      case "getManagedBotToken":
      case "replaceManagedBotToken": {
        const managed = bots.get(Number(params.user_id));
        if (!managed || managed.bot.managerBotId !== bot.id) {
          throw new ApiError(400, "Bad Request: bot not found");
        }
        if (method === "getManagedBotToken") return managed.bot.token;
        return api.issueNewToken(managed.bot.id);
      }
      case "getChat": {
        const chat = chats.get(Number(params.chat_id));
        if (!chat) throw new ApiError(400, "Bad Request: chat not found");
        return {
          ...chatOf(chat.id),
          ...(chat.linkedChatId !== undefined ? { linked_chat_id: chat.linkedChatId } : {}),
          accent_color_id: 0,
          max_reaction_count: 11,
          accepted_gift_types: {},
        };
      }
      case "getChatMember": {
        const userId = Number(params.user_id);
        if (fast) {
          return {
            status: "administrator",
            user: { id: userId, is_bot: userId === bot.id, first_name: "Load admin" },
            can_be_edited: false,
            is_anonymous: false,
            can_manage_chat: true,
            can_delete_messages: true,
            can_manage_video_chats: true,
            can_restrict_members: true,
            can_promote_members: true,
            can_change_info: true,
            can_invite_users: true,
            can_post_messages: true,
            can_edit_messages: true,
            can_pin_messages: true,
            can_manage_topics: true,
            can_send_welcome_messages: true,
          } as ChatMember;
        }
        const member = members.get(`${Number(params.chat_id)}:${userId}`);
        return (
          member ?? { status: "left", user: { id: userId, is_bot: false, first_name: "User" } }
        );
      }
      case "getChatAdministrators": {
        const prefix = `${Number(params.chat_id)}:`;
        return [...members]
          .filter(
            ([key, member]) =>
              key.startsWith(prefix) && ["creator", "administrator"].includes(member.status),
          )
          .map(([, member]) => member);
      }
      case "getChatMemberCount":
        return memberCounts.get(Number(params.chat_id)) ?? 0;
      case "getFile": {
        const fileId = String(params.file_id);
        const file = files.get(fileId);
        if (!file) throw new ApiError(400, "Bad Request: invalid file_id");
        const size = file.fileSize ?? file.content?.length;
        return {
          file_id: fileId,
          file_unique_id: file.fileUniqueId ?? `uniq-${fileId}`,
          ...(size === undefined ? {} : { file_size: size }),
          file_path: file.filePath,
        };
      }
      case "getUpdates": {
        const offset = Number(params.offset ?? 0);
        const ready = entry.updates.filter((update) => update.update_id >= offset);
        if (ready.length === 0) {
          const timeout = Math.min(Number(params.timeout ?? 0), 0.2);
          await new Promise((resolve) => setTimeout(resolve, timeout * 1000));
          return [];
        }
        entry.updates = entry.updates.filter((update) => update.update_id < offset);
        return ready;
      }
      default:
        throw new ApiError(404, "Not Found: method not found");
    }
  }

  function reply(res: FastifyReply, error: ApiError) {
    return res.status(error.errorCode).send({
      ok: false,
      error_code: error.errorCode,
      description: error.description,
      ...(error.retryAfter !== undefined ? { parameters: { retry_after: error.retryAfter } } : {}),
    });
  }

  server.addContentTypeParser(
    "multipart/form-data",
    { parseAs: "buffer" },
    (request, body, done) => {
      const contentType = String(request.headers["content-type"]);
      new Request("http://fake", { method: "POST", headers: { "content-type": contentType }, body })
        .formData()
        .then(async (form) => {
          const params: Params = {};
          const uploads = new Map<string, { fileName: string; size: number }>();
          const multipartFiles: FakeUpload[] = [];
          for (const [key, value] of form.entries()) {
            if (typeof value === "string") {
              params[key] = tryJson(value);
            } else {
              const bytes = Buffer.from(await value.arrayBuffer());
              uploads.set(key, { fileName: value.name, size: value.size });
              multipartFiles.push({ field: key, fileName: value.name, size: value.size, bytes });
            }
          }
          // grammY sends `field: "attach://<part>"` and the file as part `<part>`.
          const resolved = resolveAttachments(params, uploads) as Params;
          Object.defineProperty(resolved, MULTIPART_FILES, { value: multipartFiles });
          done(null, resolved);
        })
        .catch((error: Error) => done(error, undefined));
    },
  );

  server.post<{ Params: { botPath: string; method: string } }>(
    "/:botPath/:method",
    async (request, res) => {
      const { botPath, method } = request.params;
      const token = botPath.startsWith("bot") ? botPath.slice(3) : "";
      const botId = tokens.get(token);
      if (botId === undefined || revoked.has(token)) {
        return reply(res, new ApiError(401, "Unauthorized"));
      }
      const params = (request.body ?? {}) as Params;
      const multipartFiles = (
        request.body as Record<typeof MULTIPART_FILES, FakeUpload[]> | null
      )?.[MULTIPART_FILES];
      if (fast) {
        countFastCall(botId, method, params);
      } else {
        recorded.push({
          botId,
          method,
          params,
          ...(multipartFiles?.length ? { files: multipartFiles } : {}),
          at: Date.now(),
        });
        if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs));

        const drop = drops.find(
          (entry) =>
            entry.remaining > 0 &&
            entry.method === method &&
            (entry.botId === undefined || entry.botId === botId) &&
            (entry.chatId === undefined || Number(params.chat_id) === entry.chatId),
        );
        if (drop) {
          drop.remaining -= 1;
          res.hijack();
          res.raw.destroy();
          return res;
        }

        const injected = errors.find(
          (entry) =>
            entry.remaining > 0 &&
            entry.error.method === method &&
            (entry.error.botId === undefined || entry.error.botId === botId) &&
            (entry.error.chatId === undefined || Number(params.chat_id) === entry.error.chatId),
        );
        if (injected) {
          injected.remaining -= 1;
          const { errorCode, description, retryAfter } = injected.error;
          return reply(res, new ApiError(errorCode, description, retryAfter));
        }
      }

      try {
        const result = await handle(state(botId).bot, method, params);
        return res.send({ ok: true, result });
      } catch (error) {
        if (error instanceof ApiError) return reply(res, error);
        throw error;
      }
    },
  );

  server.get<{ Params: { botPath: string; "*": string } }>(
    "/file/:botPath/*",
    async (request, res) => {
      const token = request.params.botPath.slice(3);
      if (!tokens.has(token) || revoked.has(token)) return res.status(401).send("Unauthorized");
      fileDownloads += 1;
      const content = filesByPath.get(request.params["*"]);
      if (!content) return res.status(404).send("Not Found");
      return res.header("content-type", "application/octet-stream").send(content);
    },
  );

  await server.listen({ host: "127.0.0.1", port: options.port ?? 0 });
  const address = server.server.address();
  if (!address || typeof address === "string") throw new Error("fake Bot API has no port");
  const url = `http://127.0.0.1:${address.port}`;

  const api: FakeBotApi = {
    url,
    addBot(input) {
      const tokenId = input.token ? Number(input.token.slice(0, input.token.indexOf(":"))) : NaN;
      const id = Number.isSafeInteger(tokenId) && tokenId > 0 ? tokenId : nextBotId;
      if (bots.has(id)) throw new Error(`fake bot ${id} is already registered`);
      const token = input.token ?? generateToken(id);
      if (tokens.has(token)) throw new Error("fake bot token is already registered");
      nextBotId = Math.max(nextBotId, id + 1);
      const bot: FakeBot = {
        id,
        token,
        username: input.username,
        firstName: input.firstName ?? input.username,
        canManageBots: input.canManageBots ?? false,
        ...(input.managerBotId !== undefined ? { managerBotId: input.managerBotId } : {}),
      };
      bots.set(id, { bot, webhookInfo: {}, updates: [] });
      tokens.set(bot.token, id);
      return bot;
    },
    botInfo: (botId) => info(state(botId).bot),
    revokeToken(token) {
      revoked.add(token);
    },
    issueNewToken(botId) {
      const entry = state(botId);
      revoked.add(entry.bot.token);
      const token = generateToken(botId);
      entry.bot = { ...entry.bot, token };
      tokens.set(token, botId);
      return token;
    },
    addChat(chat) {
      chats.set(chat.id, chat);
    },
    setMember(chatId, member) {
      members.set(`${chatId}:${member.user.id}`, member);
    },
    setMemberCount(chatId, count) {
      memberCounts.set(chatId, count);
    },
    addFile(fileId, file) {
      const filePath = file.filePath ?? `files/${fileId}`;
      let fileSize = file.fileSize ?? file.content?.length;
      if (fileSize === undefined && filePath.startsWith("/")) {
        try {
          fileSize = statSync(filePath).size;
        } catch {
          fileSize = undefined;
        }
      }
      files.set(fileId, { ...file, filePath, ...(fileSize === undefined ? {} : { fileSize }) });
      if (file.content) filesByPath.set(filePath, file.content);
    },
    fileDownloadCount() {
      return fileDownloads;
    },
    injectError(error) {
      errors.push({ error, remaining: error.times ?? 1 });
    },
    injectConnectionDrop(drop) {
      drops.push({
        method: drop.method,
        ...(drop.botId !== undefined ? { botId: drop.botId } : {}),
        ...(drop.chatId !== undefined ? { chatId: drop.chatId } : {}),
        remaining: drop.times ?? 1,
      });
    },
    setLatency(ms) {
      latencyMs = Math.max(0, ms);
    },
    setWebhookInfo(botId, next) {
      const entry = state(botId);
      entry.webhookInfo = { ...entry.webhookInfo, ...next };
    },
    webhookOf: (botId) => bots.get(botId)?.webhook,
    enqueueUpdate(botId, update) {
      state(botId).updates.push(update);
    },
    rememberMessage(chatId, messageId) {
      const sent = sentMessages.get(chatId) ?? new Set<number>();
      sent.add(messageId);
      sentMessages.set(chatId, sent);
    },
    async deliverWebhook(botId, update, options) {
      const webhook = state(botId).webhook;
      if (!webhook) throw new Error(`fake bot ${botId} has no webhook`);
      const target = new URL(webhook.url);
      const base = new URL(options.baseUrl);
      target.protocol = base.protocol;
      target.host = base.host;
      return fetch(target, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(webhook.secretToken
            ? { "X-Telegram-Bot-Api-Secret-Token": webhook.secretToken }
            : {}),
        },
        body: JSON.stringify(update),
      });
    },
    calls(filter = {}) {
      return recorded.filter(
        (call) =>
          (filter.method === undefined || call.method === filter.method) &&
          (filter.botId === undefined || call.botId === filter.botId),
      );
    },
    clearCalls() {
      recorded = [];
    },
    fastStats() {
      return {
        calls: Object.fromEntries(fastCalls),
        duplicateSends: fastDuplicateSends,
        sends: fastSends,
      };
    },
    async close() {
      await server.close();
    },
  };
  return api;
}
