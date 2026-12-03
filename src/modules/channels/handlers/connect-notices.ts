import type { Redis } from "ioredis";

import { encodeCallbackData } from "../../../shared/index.js";
import type { ChannelNotifier } from "../services/channel-notifier.js";
import type { ConnectChatResult } from "../services/channel-service.js";

const NOTICE_TTL_SECONDS = 60;

export interface ConnectNoticeDeps {
  readonly redis: Redis;
  readonly notifier: ChannelNotifier;
}

/**
 * `my_chat_member` and `chat_shared` both arrive for one connection. The first
 * caller to claim `ch:notified:<botId>:<chatId>` (60 s) sends the notices.
 */
export async function claimConnectNotice(
  redis: Redis,
  botId: string,
  chatId: number,
): Promise<boolean> {
  const key = `ch:notified:${botId}:${chatId}`;
  return (await redis.set(key, "1", "EX", NOTICE_TTL_SECONDS, "NX")) === "OK";
}

export function openCardButton(channelNumber: number) {
  return {
    labelKey: "channels-btn-open-card",
    callbackData: encodeCallbackData("ch", channelNumber, "card"),
  };
}

/** Asks the tenant admins to approve a chat connected by someone else. */
export async function askApproval(
  deps: ConnectNoticeDeps,
  input: { botId: string; addedBy: number | null; result: ConnectChatResult },
): Promise<void> {
  const { channel } = input.result;
  await deps.notifier.notifyTenantAdmins(
    channel.tenantId,
    input.botId,
    "channels-pending-approval",
    { title: channel.title, userId: String(input.addedBy ?? "?") },
    {
      buttons: [
        [
          {
            labelKey: "channels-btn-approve",
            callbackData: encodeCallbackData("ch", channel.number, "on"),
          },
        ],
      ],
    },
  );
}

/** Notices after `my_chat_member`: the adder learns the outcome, admins approve strangers. */
export async function announceConnection(
  deps: ConnectNoticeDeps,
  input: { botId: string; addedBy: number | null; result: ConnectChatResult },
): Promise<void> {
  const { channel, activated } = input.result;
  const params = { title: channel.title };
  if (activated) {
    if (input.addedBy === null) return;
    await deps.notifier.notifyUsers(input.botId, [input.addedBy], "channels-connected", params, {
      buttons: [[openCardButton(channel.number)]],
    });
    return;
  }
  await askApproval(deps, input);
  if (input.addedBy !== null) {
    await deps.notifier.notifyUsers(
      input.botId,
      [input.addedBy],
      "channels-pending-for-adder",
      params,
    );
  }
}
