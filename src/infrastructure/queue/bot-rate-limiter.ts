import type { Redis } from "ioredis";

import type { Logger } from "../logger/index.js";

export type RateLimitChatType = "private" | "group" | "supergroup" | "channel";

export type RateLimitDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly waitMs: number; readonly bucket: "bot" | "chat" };

export interface BotRateLimiter {
  /**
   * Takes one token from the bot bucket and, when `chatId` is given, from the
   * chat bucket. Both are taken or neither; otherwise returns the wait time.
   */
  acquire(
    botId: string,
    chatId: number | null,
    chatType: RateLimitChatType | null,
  ): Promise<RateLimitDecision>;
}

export interface BotRateLimiterOptions {
  readonly redis: Redis;
  readonly botRatePerSecond: number;
  readonly logger: Logger;
}

/** Bucket size and refill per millisecond for a chat type (Telegram flood limits). */
function chatBucket(chatType: RateLimitChatType): { capacity: number; refillPerMs: number } {
  // 1 message per second in private chats; 20 per minute in groups and channels.
  return chatType === "private"
    ? { capacity: 1, refillPerMs: 1 / 1000 }
    : { capacity: 5, refillPerMs: 1 / 3000 };
}

/**
 * Token buckets in Redis hashes `{ tokens, ts }`, refilled from Redis `TIME`
 * so every process sees the same clock. Returns `{ok, waitMs, bucket}`.
 * KEYS: bot bucket, chat bucket. ARGV: botCapacity, botRefillPerMs,
 * chatCapacity (0 = no chat), chatRefillPerMs.
 */
const ACQUIRE_LUA = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)

local function refill(key, cap, rate)
  local v = redis.call('HMGET', key, 'tokens', 'ts')
  local tokens = tonumber(v[1])
  local ts = tonumber(v[2])
  if tokens == nil or ts == nil then
    return cap
  end
  return math.min(cap, tokens + math.max(0, now - ts) * rate)
end

local function save(key, tokens, cap, rate)
  redis.call('HSET', key, 'tokens', tostring(tokens), 'ts', tostring(now))
  redis.call('PEXPIRE', key, math.max(1000, math.ceil(2 * cap / rate)))
end

local botCap = tonumber(ARGV[1])
local botRate = tonumber(ARGV[2])
local chatCap = tonumber(ARGV[3])
local chatRate = tonumber(ARGV[4])
local hasChat = chatCap > 0

local botTokens = refill(KEYS[1], botCap, botRate)
local chatTokens = 0
if hasChat then
  chatTokens = refill(KEYS[2], chatCap, chatRate)
end

local botWait = 0
local chatWait = 0
if botTokens < 1 then
  botWait = math.ceil((1 - botTokens) / botRate)
end
if hasChat and chatTokens < 1 then
  chatWait = math.ceil((1 - chatTokens) / chatRate)
end

local ok = botWait == 0 and chatWait == 0
if ok then
  botTokens = botTokens - 1
  chatTokens = chatTokens - 1
end

save(KEYS[1], botTokens, botCap, botRate)
if hasChat then
  save(KEYS[2], chatTokens, chatCap, chatRate)
end

if ok then
  return {1, 0, ''}
end
if botWait >= chatWait then
  return {0, botWait, 'bot'}
end
return {0, chatWait, 'chat'}
`;

const COMMAND = "tgRateAcquire";

type AcquireCommand = (
  botKey: string,
  chatKey: string,
  botCapacity: number,
  botRefillPerMs: number,
  chatCapacity: number,
  chatRefillPerMs: number,
) => Promise<[number, number, string]>;

export function createBotRateLimiter(options: BotRateLimiterOptions): BotRateLimiter {
  const { redis } = options;
  const logger = options.logger.child({ component: "rate-limiter" });
  if (!(COMMAND in redis)) {
    redis.defineCommand(COMMAND, { numberOfKeys: 2, lua: ACQUIRE_LUA });
  }
  const acquireCommand = (redis as unknown as Record<string, AcquireCommand>)[COMMAND];
  if (!acquireCommand) throw new Error("rate limiter command is not defined");
  const botCapacity = options.botRatePerSecond;
  const botRefillPerMs = options.botRatePerSecond / 1000;

  return {
    async acquire(botId, chatId, chatType) {
      const chat = chatId !== null && chatType !== null ? chatBucket(chatType) : null;
      const [ok, waitMs, bucket] = await acquireCommand.call(
        redis,
        `tg:rl:${botId}`,
        chat ? `tg:rl:${botId}:${chatId}` : `tg:rl:${botId}:none`,
        botCapacity,
        botRefillPerMs,
        chat?.capacity ?? 0,
        chat?.refillPerMs ?? 0,
      );
      if (ok === 1) return { ok: true };
      const decision = {
        ok: false as const,
        waitMs: Number(waitMs),
        bucket: bucket === "chat" ? ("chat" as const) : ("bot" as const),
      };
      logger.debug(
        { botId, chatId, bucket: decision.bucket, waitMs: decision.waitMs },
        "rate limited",
      );
      return decision;
    },
  };
}
