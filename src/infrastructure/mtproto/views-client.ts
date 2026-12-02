import type { Logger } from "../logger/index.js";

export interface MtprotoConfig {
  readonly apiId: number;
  readonly apiHash: string;
  readonly session: string;
}

export interface ViewCount {
  readonly messageId: number;
  readonly views: number | null;
  readonly forwards: number | null;
}

export interface MtprotoViews {
  getViews(
    peer: { readonly chatId: number; readonly username: string | null },
    messageIds: readonly number[],
  ): Promise<ViewCount[]>;
  close(): Promise<void>;
}

export type MtprotoErrorCode =
  "flood_wait" | "peer_unavailable" | "session_invalid" | "request_failed";

export class MtprotoError extends Error {
  readonly code: MtprotoErrorCode;
  readonly waitSeconds?: number;

  constructor(code: MtprotoErrorCode, options: { readonly waitSeconds?: number } = {}) {
    super(code);
    this.name = "MtprotoError";
    this.code = code;
    if (options.waitSeconds !== undefined) this.waitSeconds = options.waitSeconds;
  }
}

type TeleprotoClient = Awaited<ReturnType<typeof loadClient>>;

async function loadClient(config: MtprotoConfig) {
  const [{ TelegramClient, Api }, { StringSession }] = await Promise.all([
    import("teleproto"),
    import("teleproto/sessions"),
  ]);
  const client = new TelegramClient(
    new StringSession(config.session),
    config.apiId,
    config.apiHash,
    {
      connectionRetries: 3,
    },
  );
  client.setLogLevel("error" as Parameters<typeof client.setLogLevel>[0]);
  await client.connect();
  return { client, Api };
}

function errorText(error: unknown): string {
  if (error && typeof error === "object") {
    const record = error as { errorMessage?: unknown; message?: unknown };
    if (typeof record.errorMessage === "string") return record.errorMessage;
    if (typeof record.message === "string") return record.message;
  }
  return "";
}

const SESSION_ERRORS =
  /^(AUTH_KEY_UNREGISTERED|SESSION_REVOKED|USER_DEACTIVATED|AUTH_KEY_DUPLICATED)$/;
const PEER_ERRORS =
  /^(CHANNEL_PRIVATE|CHANNEL_INVALID|PEER_ID_INVALID|USERNAME_NOT_OCCUPIED|USERNAME_INVALID)$/;

/** Maps teleproto/RPC errors to the small error vocabulary jobs understand. */
export function mapMtprotoError(error: unknown, resolutionFailure = false): MtprotoError {
  const text = errorText(error);
  const flood = /FLOOD_WAIT(?:_(\d+))?/.exec(text);
  const seconds =
    error &&
    typeof error === "object" &&
    typeof (error as { seconds?: unknown }).seconds === "number"
      ? ((error as { seconds: number }).seconds as number)
      : undefined;
  if (flood || seconds !== undefined) {
    const waitSeconds = seconds ?? (flood?.[1] ? Number(flood[1]) : 1);
    return new MtprotoError("flood_wait", { waitSeconds });
  }
  if (SESSION_ERRORS.test(text)) return new MtprotoError("session_invalid");
  if (PEER_ERRORS.test(text) || resolutionFailure) return new MtprotoError("peer_unavailable");
  return new MtprotoError("request_failed");
}

/**
 * Optional MTProto reader. The dependency and the network connection load lazily
 * on first use, so a worker without view jobs never touches Telegram MTProto.
 */
export function createMtprotoViews(
  config: MtprotoConfig | undefined,
  logger: Logger,
): MtprotoViews | null {
  if (!config) {
    logger.debug("mtproto views disabled: keys not set");
    return null;
  }
  const mtprotoConfig: MtprotoConfig = config;
  logger.info("mtproto views enabled");

  let clientPromise: Promise<TeleprotoClient> | undefined;
  let dialogsWarmed = false;
  let disabled = false;

  async function connected(): Promise<TeleprotoClient> {
    if (disabled) throw new MtprotoError("session_invalid");
    clientPromise ??= loadClient(mtprotoConfig);
    return clientPromise;
  }

  async function resolvePeer(
    client: TeleprotoClient["client"],
    peer: {
      readonly chatId: number;
      readonly username: string | null;
    },
  ) {
    const entity = peer.username ?? peer.chatId;
    try {
      return await client.getInputEntity(entity);
    } catch (first) {
      if (!dialogsWarmed) {
        dialogsWarmed = true;
        try {
          await client.getDialogs({ limit: 500 });
        } catch (warmError) {
          // A flood or session failure of the warm-up itself keeps its own mapping.
          throw mapMtprotoError(warmError, true);
        }
        try {
          return await client.getInputEntity(entity);
        } catch (second) {
          throw mapMtprotoError(second, true);
        }
      }
      throw mapMtprotoError(first, true);
    }
  }

  return {
    async getViews(peer, messageIds) {
      if (disabled) throw new MtprotoError("session_invalid");
      let client: TeleprotoClient["client"];
      let Api: TeleprotoClient["Api"];
      try {
        ({ client, Api } = await connected());
      } catch (error) {
        const mapped = error instanceof MtprotoError ? error : mapMtprotoError(error);
        if (mapped.code === "session_invalid") {
          disabled = true;
        } else {
          // A connect failure must not poison later calls: the next one reconnects.
          clientPromise = undefined;
        }
        throw mapped;
      }
      try {
        const inputPeer = await resolvePeer(client, peer);
        const result = await client.invoke(
          new Api.messages.GetMessagesViews({
            peer: inputPeer,
            id: [...messageIds],
            increment: false,
          }),
        );
        return messageIds.map((messageId, index) => {
          const value = result.views[index];
          return {
            messageId,
            views: value?.views ?? null,
            forwards: value?.forwards ?? null,
          };
        });
      } catch (error) {
        if (error instanceof MtprotoError) {
          if (error.code === "session_invalid") disabled = true;
          throw error;
        }
        const mapped = mapMtprotoError(error);
        if (mapped.code === "session_invalid") disabled = true;
        throw mapped;
      }
    },

    async close() {
      if (!clientPromise) return;
      try {
        const { client } = await clientPromise;
        await client.disconnect();
      } catch (error) {
        logger.warn({ err: error }, "mtproto disconnect failed");
      }
    },
  };
}
