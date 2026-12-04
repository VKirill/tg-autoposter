import type { MiddlewareFn } from "grammy";

import {
  CANCEL_CALLBACK,
  MAIN_MENU_CALLBACK,
  type BotContext,
} from "../infrastructure/telegram/index.js";

export type ResetWaitingStatesResult =
  | boolean
  | {
      readonly cleared: boolean;
      readonly removeReplyKeyboard?: boolean;
    };

type MaybePromise<T> = T | Promise<T>;

export type ResetWaitingStates = (ctx: BotContext) => MaybePromise<ResetWaitingStatesResult>;
export type OpenMainMenu = (
  ctx: BotContext,
  options: { readonly edit: boolean },
) => MaybePromise<void>;

export interface DialogEscapeDeps {
  readonly resetWaitingStates: ResetWaitingStates;
  readonly openMainMenu: OpenMainMenu;
}

type EscapeKind = "cancel-command" | "command" | "main-menu" | "cancel-button";

interface ResetOutcome {
  readonly cleared: boolean;
  readonly removeReplyKeyboard: boolean;
}

function commandAtStart(ctx: BotContext): string | undefined {
  const text = ctx.message?.text;
  if (!text) return undefined;
  const entity = ctx.message.entities?.find((candidate) => candidate.type === "bot_command");
  if (!entity || entity.offset !== 0) return undefined;
  return text.slice(0, entity.length);
}

function classify(ctx: BotContext): EscapeKind | undefined {
  const command = commandAtStart(ctx);
  if (command) {
    const normalized = command.toLowerCase();
    return normalized === "/cancel" || normalized.startsWith("/cancel@")
      ? "cancel-command"
      : "command";
  }
  if (ctx.callbackQuery?.data === MAIN_MENU_CALLBACK) return "main-menu";
  if (ctx.callbackQuery?.data === CANCEL_CALLBACK) return "cancel-button";
  return undefined;
}

function normalizeReset(result: ResetWaitingStatesResult): ResetOutcome {
  if (typeof result === "boolean") return { cleared: result, removeReplyKeyboard: false };
  return { cleared: result.cleared, removeReplyKeyboard: result.removeReplyKeyboard === true };
}

async function resetSafely(
  ctx: BotContext,
  kind: EscapeKind,
  resetWaitingStates: ResetWaitingStates,
): Promise<ResetOutcome> {
  try {
    return normalizeReset(await resetWaitingStates(ctx));
  } catch (err) {
    ctx.log.warn({ err, kind }, "failed to reset waiting states");
    return { cleared: false, removeReplyKeyboard: false };
  }
}

async function forceClose(
  ctx: BotContext,
  kind: EscapeKind,
  active: Record<string, number>,
): Promise<void> {
  const dialogs = Object.keys(active);
  if (dialogs.length === 0) return;
  await ctx.conversation.exitAll();
  ctx.log.info({ kind, dialogs }, "dialog force-closed");
}

/**
 * Gives commands and the shared navigation buttons priority over open dialogs.
 * Runs inside the conversations plugin so `exitAll` can still mutate the state
 * before the plugin persists it at the end of the update.
 */
export function createDialogEscapeMiddleware(deps: DialogEscapeDeps): MiddlewareFn<BotContext> {
  return async (ctx, next) => {
    if (ctx.chat?.type !== "private" || !ctx.from) {
      await next();
      return;
    }
    const kind = classify(ctx);
    if (!kind) {
      await next();
      return;
    }

    if (kind === "cancel-button") {
      await ctx.answerCallbackQuery({ text: ctx.t("common-cancelled") }).catch(() => undefined);
    }
    const reset = await resetSafely(ctx, kind, deps.resetWaitingStates);

    if (kind === "command" || kind === "main-menu") {
      const active = await ctx.conversation.active();
      ctx.log.debug(
        { kind, activeDialogs: Object.keys(active), clearedPending: reset.cleared },
        "dialog escape",
      );
      await forceClose(ctx, kind, active);
      await next();
      return;
    }

    const activeBefore = await ctx.conversation.active();
    ctx.log.debug(
      { kind, activeDialogs: Object.keys(activeBefore), clearedPending: reset.cleared },
      "dialog escape",
    );
    if (Object.keys(activeBefore).length > 0) {
      await next();
      const activeAfter = await ctx.conversation.active();
      await forceClose(ctx, kind, activeAfter);
    }

    if (kind === "cancel-command") {
      if (reset.removeReplyKeyboard) {
        await ctx.reply(ctx.t("common-cancelled"), {
          reply_markup: { remove_keyboard: true as const },
        });
      } else {
        await ctx.reply(ctx.t("common-cancelled"));
      }
      await deps.openMainMenu(ctx, { edit: false });
      return;
    }
    await deps.openMainMenu(ctx, { edit: true });
  };
}
