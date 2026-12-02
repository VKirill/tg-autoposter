import type { Api } from "grammy";

import type { SendStep } from "../models/post-content.js";

/** A send plan failed part-way; `sentMessageIds` lists what Telegram already accepted. */
export class SendPlanError extends Error {
  readonly sentMessageIds: number[];

  constructor(cause: unknown, sentMessageIds: number[]) {
    super("send plan failed", { cause });
    this.name = "SendPlanError";
    this.sentMessageIds = sentMessageIds;
  }
}

type RawParams<M extends keyof Api["raw"]> = Parameters<Api["raw"][M]>[0];

/** Runs one Bot API call of a send plan and returns the ids of the sent messages. */
export async function executeSendStep(api: Api, chatId: number, step: SendStep): Promise<number[]> {
  switch (step.method) {
    case "sendMessage": {
      const params = { chat_id: chatId, ...step.params } as RawParams<"sendMessage">;
      return [(await api.raw.sendMessage(params)).message_id];
    }
    case "sendRichMessage": {
      const params = { chat_id: chatId, ...step.params } as RawParams<"sendRichMessage">;
      return [(await api.raw.sendRichMessage(params)).message_id];
    }
    case "sendMediaGroup": {
      const params = { chat_id: chatId, ...step.params } as RawParams<"sendMediaGroup">;
      return (await api.raw.sendMediaGroup(params)).map((message) => message.message_id);
    }
    case "sendPhoto": {
      const { media, ...rest } = step.params;
      const params = { chat_id: chatId, photo: media, ...rest } as RawParams<"sendPhoto">;
      return [(await api.raw.sendPhoto(params)).message_id];
    }
    case "sendVideo": {
      const { media, ...rest } = step.params;
      const params = { chat_id: chatId, video: media, ...rest } as RawParams<"sendVideo">;
      return [(await api.raw.sendVideo(params)).message_id];
    }
    case "sendAnimation": {
      const { media, ...rest } = step.params;
      const params = { chat_id: chatId, animation: media, ...rest } as RawParams<"sendAnimation">;
      return [(await api.raw.sendAnimation(params)).message_id];
    }
    case "sendDocument": {
      const { media, ...rest } = step.params;
      const params = { chat_id: chatId, document: media, ...rest } as RawParams<"sendDocument">;
      return [(await api.raw.sendDocument(params)).message_id];
    }
    case "sendAudio": {
      const { media, ...rest } = step.params;
      const params = { chat_id: chatId, audio: media, ...rest } as RawParams<"sendAudio">;
      return [(await api.raw.sendAudio(params)).message_id];
    }
    case "sendVoice": {
      const { media, ...rest } = step.params;
      const params = { chat_id: chatId, voice: media, ...rest } as RawParams<"sendVoice">;
      return [(await api.raw.sendVoice(params)).message_id];
    }
  }
}

/** Runs the steps in order; on failure throws `SendPlanError` with the ids sent so far. */
export async function executeSendPlan(
  api: Api,
  chatId: number,
  steps: readonly SendStep[],
): Promise<number[]> {
  const sent: number[] = [];
  for (const step of steps) {
    try {
      sent.push(...(await executeSendStep(api, chatId, step)));
    } catch (error) {
      throw new SendPlanError(error, sent);
    }
  }
  return sent;
}
