import { beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "../logger/index.js";
import { createMtprotoViews, mapMtprotoError, MtprotoError } from "./views-client.js";

const harness = vi.hoisted(() => {
  const state = {
    forbidLoad: false,
    invoke: vi.fn(),
    getInputEntity: vi.fn(),
    getDialogs: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    constructorArgs: [] as unknown[],
  };
  return state;
});

vi.mock("teleproto", () => {
  if (harness.forbidLoad) throw new Error("must not load");
  class GetMessagesViews {
    args: unknown;
    constructor(args: unknown) {
      this.args = args;
    }
  }
  class TelegramClient {
    constructor(...args: unknown[]) {
      harness.constructorArgs = args;
    }
    setLogLevel = vi.fn();
    connect = harness.connect;
    disconnect = harness.disconnect;
    getInputEntity = harness.getInputEntity;
    getDialogs = harness.getDialogs;
    invoke = harness.invoke;
    session = { save: () => "saved" };
  }
  return {
    TelegramClient,
    Api: { messages: { GetMessagesViews } },
  };
});

vi.mock("teleproto/sessions", () => ({
  StringSession: class StringSession {
    value: unknown;
    constructor(value: unknown) {
      this.value = value;
    }
  },
}));

const logger = createLogger({ level: "silent", version: "test" });
const config = {
  apiId: 123,
  apiHash: "0123456789abcdef0123456789abcdef",
  session: "session-value",
};

function rpcError(errorMessage: string) {
  return Object.assign(new Error(errorMessage), { errorMessage });
}

describe("createMtprotoViews", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    harness.forbidLoad = false;
    harness.getInputEntity.mockResolvedValue({ kind: "inputPeer" });
    harness.connect.mockResolvedValue(undefined);
    harness.disconnect.mockResolvedValue(undefined);
  });

  it("returns null without a config and never loads teleproto", () => {
    harness.forbidLoad = true;
    expect(createMtprotoViews(undefined, logger)).toBeNull();
  });

  it("connects lazily on first use and maps view rows to message ids", async () => {
    const views = createMtprotoViews(config, logger);
    expect(views).not.toBeNull();
    harness.invoke.mockResolvedValue({
      views: [
        { views: 100, forwards: 5 },
        { views: undefined, forwards: undefined },
      ],
    });
    const result = await views!.getViews({ chatId: -100123, username: "chan" }, [10, 11]);
    expect(harness.connect).toHaveBeenCalledTimes(1);
    expect(harness.getInputEntity).toHaveBeenCalledWith("chan");
    expect(result).toEqual([
      { messageId: 10, views: 100, forwards: 5 },
      { messageId: 11, views: null, forwards: null },
    ]);
    await views!.close();
    expect(harness.disconnect).toHaveBeenCalledTimes(1);
  });

  it("warms up dialogs once and retries the peer resolution", async () => {
    const views = createMtprotoViews(config, logger)!;
    harness.getInputEntity.mockRejectedValueOnce(rpcError("CHANNEL_PRIVATE")).mockResolvedValue({
      kind: "inputPeer",
    });
    harness.getDialogs.mockResolvedValue([]);
    harness.invoke.mockResolvedValue({ views: [{ views: 1, forwards: 0 }] });
    const result = await views.getViews({ chatId: -100123, username: null }, [7]);
    expect(harness.getDialogs).toHaveBeenCalledTimes(1);
    expect(result[0]).toEqual({ messageId: 7, views: 1, forwards: 0 });
  });

  it("maps FLOOD_WAIT_17 to flood_wait with waitSeconds", async () => {
    const views = createMtprotoViews(config, logger)!;
    harness.invoke.mockRejectedValue(rpcError("FLOOD_WAIT_17"));
    const error = await views.getViews({ chatId: 1, username: null }, [1]).catch((e) => e);
    expect(error).toBeInstanceOf(MtprotoError);
    expect(error.code).toBe("flood_wait");
    expect(error.waitSeconds).toBe(17);
  });

  it("maps SESSION_REVOKED to session_invalid and disables later calls", async () => {
    const views = createMtprotoViews(config, logger)!;
    harness.invoke.mockRejectedValue(rpcError("SESSION_REVOKED"));
    const first = await views.getViews({ chatId: 1, username: null }, [1]).catch((e) => e);
    expect(first.code).toBe("session_invalid");
    harness.invoke.mockClear();
    const second = await views.getViews({ chatId: 1, username: null }, [1]).catch((e) => e);
    expect(second.code).toBe("session_invalid");
    expect(harness.invoke).not.toHaveBeenCalled();
  });

  it("maps CHANNEL_PRIVATE after the retry to peer_unavailable", async () => {
    const views = createMtprotoViews(config, logger)!;
    harness.getInputEntity.mockRejectedValue(rpcError("CHANNEL_PRIVATE"));
    harness.getDialogs.mockResolvedValue([]);
    const error = await views.getViews({ chatId: 1, username: null }, [1]).catch((e) => e);
    expect(error.code).toBe("peer_unavailable");
  });

  it("maps unknown failures to request_failed", async () => {
    const views = createMtprotoViews(config, logger)!;
    harness.invoke.mockRejectedValue(rpcError("INTERNAL_SERVER_ERROR"));
    const error = await views.getViews({ chatId: 1, username: null }, [1]).catch((e) => e);
    expect(error.code).toBe("request_failed");
  });
});

describe("mapMtprotoError", () => {
  it("uses numeric seconds even without the error text", () => {
    const error = mapMtprotoError({ seconds: 30 });
    expect(error.code).toBe("flood_wait");
    expect(error.waitSeconds).toBe(30);
  });
});
