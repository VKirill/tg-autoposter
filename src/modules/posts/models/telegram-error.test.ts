import { describe, expect, it } from "vitest";

import { classifyTelegramError } from "./telegram-error.js";

const api = (errorCode: number, description: string) =>
  classifyTelegramError({ kind: "api", errorCode, description });

describe("classifyTelegramError", () => {
  it("403 → bot_forbidden", () => {
    expect(api(403, "Forbidden: bot was kicked from the channel chat")).toEqual({
      action: "fail",
      code: "bot_forbidden",
    });
  });

  it.each([
    "Bad Request: not enough rights to send text messages to the chat",
    "Bad Request: need administrator rights in the channel chat",
    "Bad Request: have no rights to send a message",
    "Bad Request: CHAT_WRITE_FORBIDDEN",
    "Bad Request: chat_admin_required",
    "BAD REQUEST: NOT ENOUGH RIGHTS",
  ])("400 %j → rights_missing", (description) => {
    expect(api(400, description)).toEqual({ action: "fail", code: "rights_missing" });
  });

  it.each([
    ["Bad Request: chat not found", "chat_not_found"],
    ["Bad Request: Chat Not Found", "chat_not_found"],
    ["Bad Request: message thread not found", "topic_unavailable"],
    ["Bad Request: TOPIC_CLOSED", "topic_unavailable"],
    ["Bad Request: topic_deleted", "topic_unavailable"],
    ["Bad Request: wrong file identifier/HTTP URL specified", "media_unavailable"],
    ["Bad Request: wrong remote file identifier specified", "media_unavailable"],
    ["Bad Request: FILE_REFERENCE_EXPIRED: file reference expired", "media_unavailable"],
    ["Bad Request: failed to get HTTP URL content", "media_unavailable"],
    ["Bad Request: message text is empty", "bad_request"],
  ])("400 %j → %s", (description, code) => {
    expect(api(400, description)).toEqual({ action: "fail", code });
  });

  it("429 → retry rate_limited", () => {
    expect(api(429, "Too Many Requests: retry after 45")).toEqual({
      action: "retry",
      code: "rate_limited",
    });
  });

  it.each([500, 502, 503])("%i → retry telegram_unavailable", (code) => {
    expect(api(code, "Internal Server Error")).toEqual({
      action: "retry",
      code: "telegram_unavailable",
    });
  });

  it("network → unknown", () => {
    expect(classifyTelegramError({ kind: "network" })).toEqual({
      action: "unknown",
      code: "network_error",
    });
  });
});
