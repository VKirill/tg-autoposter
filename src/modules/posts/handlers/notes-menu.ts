import type { Conversation } from "@grammyjs/conversations";
import type { Composer } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import type { I18n } from "../../../infrastructure/i18n/index.js";
import {
  answerStaleCallback,
  backRow,
  cancelRow,
  mainMenuRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext, type TenantRole } from "../../../shared/index.js";
import type { NoteKind } from "../models/post-status.js";
import { validate } from "../models/post-content.js";
import type { NoteService } from "../services/note-service.js";
import { errorParams } from "../services/post-errors.js";
import type { PostHandlerDeps } from "./composer.js";
import { formatWhen } from "./format.js";
import { alertError, showMenu } from "./post-menu.js";
import { snippetOf } from "./schedule-list.js";

export const NOTES_CALLBACK = /^n\|(\d+)\|(.+)$/;
export const NOTE_COMMAND = /^\/note(\d+)(?:@\w+)?$/;
export const NOTE_RENAME_CONVERSATION = "posts-note-rename";

const FILTERS = ["all", "draft", "template", "creative", "imported"] as const;
type NoteFilter = (typeof FILTERS)[number];
/** Kinds a user can set by hand; `imported` is set by imports only. */
const SETTABLE_KINDS: readonly NoteKind[] = ["draft", "template", "creative"];
const KIND_ICON: Readonly<Record<NoteKind, string>> = {
  draft: "📝",
  template: "🧩",
  creative: "💰",
  imported: "📥",
};

const noteCb = (noteNo: number, arg: string) => encodeCallbackData("n", noteNo, arg);

export interface NoteRenameArg {
  readonly noteId: string;
  readonly noteNumber: number;
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

type NoteCardDeps = Pick<PostHandlerDeps, "queries">;

/** The note card; shared by menu actions and the rename dialog's cancel branch. */
async function renderNoteCard(
  ctx: BotConversationContext,
  deps: NoteCardDeps,
  tenant: TenantContext,
  number: number,
): Promise<void> {
  const card = await deps.queries.getNoteCard(tenant, number);
  if (!card) {
    await showMenu(ctx, ctx.t("common-error-not-found"), {
      inline_keyboard: [mainMenuRow(ctx.t)],
    });
    return;
  }
  const { note, usedBy } = card;
  const text = ctx.t("notes-card", {
    number: note.number,
    kind: ctx.t(`notes-kind-${note.kind}`),
    title: snippetOf(ctx.t, note),
    source: ctx.t(`notes-source-${note.source}`),
    created: formatWhen(note.createdAt, ctx.locale, "UTC"),
    used: usedBy,
  });
  await showMenu(ctx, text, {
    inline_keyboard: [
      [
        { text: `🚀 ${ctx.t("notes-btn-use")}`, callback_data: noteCb(number, "use") },
        { text: `✏️ ${ctx.t("notes-btn-rename")}`, callback_data: noteCb(number, "rn") },
      ],
      SETTABLE_KINDS.map((kind) => ({
        text: `${note.kind === kind ? "• " : ""}${ctx.t(`notes-kind-${kind}`)}`,
        callback_data: noteCb(number, `k.${kind}`),
      })),
      [
        { text: `🗑 ${ctx.t("notes-btn-delete")}`, callback_data: noteCb(number, "del") },
        { text: ctx.t("common-btn-back"), callback_data: noteCb(0, "l.all.0") },
      ],
    ],
  });
}

/** Asks for a new note title (≤ 100 characters, `-` clears it). */
export function createNoteRenameConversation(deps: {
  i18n: I18n;
  notes: NoteService;
  queries: NoteCardDeps["queries"];
}) {
  return async function noteRenameConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: NoteRenameArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((l) => l === arg.locale) ?? deps.i18n.defaultLocale;
    const t = (key: string) => deps.i18n.t(locale, key);
    const tenant: TenantContext = {
      tenantId: arg.tenantId,
      botId: arg.botId,
      actorTelegramId: arg.actorTelegramId,
      role: arg.role,
    };
    const cancelData = encodeCallbackData("n", arg.noteNumber, "rnx");
    const backKeyboard = {
      inline_keyboard: [backRow(t, encodeCallbackData("n", arg.noteNumber, "card"))],
    };
    const isDialogInput = (input: BotConversationContext): boolean =>
      input.message?.text !== undefined || input.callbackQuery?.data === cancelData;
    await ctx.reply(t("notes-rename-ask"), {
      reply_markup: { inline_keyboard: [cancelRow(t, cancelData)] },
    });
    const answer = await conversation.waitUntil(isDialogInput, {
      otherwise: answerStaleCallback,
    });
    if (answer.callbackQuery?.data === cancelData) {
      await answer.answerCallbackQuery();
      answer.log.debug(
        { screen: "note-rename", origin: `note:${arg.noteNumber}` },
        "posts dialog cancelled",
      );
      await renderNoteCard(answer, deps, tenant, arg.noteNumber);
      return;
    }
    const text = answer.message?.text ?? "";
    if (text.trim() === "/cancel") {
      return;
    }
    const reply = await conversation.external(async () => {
      const result = await deps.notes.rename(tenant, arg.noteId, text);
      return result.ok
        ? deps.i18n.t(locale, "common-done")
        : deps.i18n.t(locale, result.error.messageKey, errorParams(result.error));
    });
    await answer.reply(reply, { reply_markup: backKeyboard });
  };
}

/** `/notes`, `/note<N>` and the note card: use as a post, rename, kind, delete. */
export function registerNotesMenu(composer: Composer<BotContext>, deps: PostHandlerDeps): void {
  const { queries, notes } = deps;

  async function renderList(
    ctx: BotContext,
    tenant: TenantContext,
    filter: NoteFilter,
    page: number,
  ): Promise<void> {
    const list = await queries.listNotes(tenant, filter, page);
    const lines = [ctx.t("notes-title")];
    if (list.items.length === 0) lines.push("", ctx.t("notes-empty"));
    for (const { note } of list.items) {
      lines.push(`/note${note.number} · ${KIND_ICON[note.kind]} · ${snippetOf(ctx.t, note)}`);
    }
    const keyboard: InlineKeyboardButton[][] = [
      FILTERS.slice(0, 3).map((kind) => ({
        text: `${kind === filter ? "• " : ""}${ctx.t(`notes-kind-${kind}`)}`,
        callback_data: noteCb(0, `l.${kind}.0`),
      })),
      FILTERS.slice(3).map((kind) => ({
        text: `${kind === filter ? "• " : ""}${ctx.t(`notes-kind-${kind}`)}`,
        callback_data: noteCb(0, `l.${kind}.0`),
      })),
    ];
    if (list.pages > 1) {
      const row: InlineKeyboardButton[] = [];
      if (list.page > 0)
        row.push({ text: "‹", callback_data: noteCb(0, `l.${filter}.${list.page - 1}`) });
      row.push({
        text: ctx.t("posts-page", { page: list.page + 1, pages: list.pages }),
        callback_data: noteCb(0, `l.${filter}.${list.page}`),
      });
      if (list.page < list.pages - 1) {
        row.push({ text: "›", callback_data: noteCb(0, `l.${filter}.${list.page + 1}`) });
      }
      keyboard.push(row);
    }
    keyboard.push(mainMenuRow(ctx.t));
    await showMenu(ctx, lines.join("\n"), { inline_keyboard: keyboard });
  }

  const renderCard = (ctx: BotContext, tenant: TenantContext, number: number) =>
    renderNoteCard(ctx, deps, tenant, number);

  const privateChats = composer.chatType("private");
  privateChats.command("notes", async (ctx) => {
    if (!ctx.tenant) return;
    if (!(await notes.canUseNotes(ctx.tenant))) {
      await ctx.reply(ctx.t("posts-no-permission"));
      return;
    }
    await renderList(ctx, ctx.tenant, "all", 0);
  });
  privateChats.hears(NOTE_COMMAND, async (ctx) => {
    if (!ctx.tenant) return;
    if (!(await notes.canUseNotes(ctx.tenant))) {
      await ctx.reply(ctx.t("posts-no-permission"));
      return;
    }
    await renderCard(ctx, ctx.tenant, Number(ctx.match[1]));
  });

  composer.callbackQuery(NOTES_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant || !(await notes.canUseNotes(tenant))) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const number = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";

    const list = /^l\.([a-z]+)\.(\d+)$/.exec(arg);
    if (list) {
      const filter = FILTERS.find((kind) => kind === list[1]) ?? "all";
      await ctx.answerCallbackQuery();
      await renderList(ctx, tenant, filter, Number(list[2]));
      return;
    }
    if (number === 0) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }

    const kind = /^k\.([a-z]+)$/.exec(arg);
    if (kind) {
      const target = SETTABLE_KINDS.find((value) => value === kind[1]);
      const result = target ? await notes.setKind(tenant, number, target) : null;
      if (!result) {
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      } else if (!result.ok) {
        await alertError(ctx, result.error);
      } else {
        await ctx.answerCallbackQuery();
        await renderCard(ctx, tenant, number);
      }
      return;
    }

    switch (arg) {
      case "card":
        await ctx.answerCallbackQuery();
        await renderCard(ctx, tenant, number);
        return;
      case "use": {
        const result = await notes.useAsDraft(tenant, number);
        if (!result.ok) {
          await alertError(ctx, result.error);
          return;
        }
        await ctx.answerCallbackQuery();
        const { post, note } = result.value;
        if (!post || !ctx.chat) return;
        const loaded = await deps.drafts.loadPost(tenant, post.id);
        await deps.preview.send(
          { api: ctx.api, telegramBotId: ctx.me.id, username: ctx.me.username ?? "" },
          ctx.chat.id,
          {
            post,
            note,
            channel: loaded?.channel ?? null,
            issues: validate(note.content),
            locale: ctx.locale,
            tenant,
          },
        );
        return;
      }
      case "rn": {
        const card = await queries.getNoteCard(tenant, number);
        if (!card) {
          await ctx.answerCallbackQuery({ text: ctx.t("common-error-not-found") });
          return;
        }
        await ctx.answerCallbackQuery();
        const arg: NoteRenameArg = {
          noteId: card.note.id,
          noteNumber: card.note.number,
          locale: ctx.locale,
          tenantId: tenant.tenantId,
          botId: tenant.botId,
          actorTelegramId: tenant.actorTelegramId,
          role: tenant.role,
        };
        await ctx.conversation.enter(NOTE_RENAME_CONVERSATION, arg);
        return;
      }
      case "del":
        await ctx.answerCallbackQuery();
        await showMenu(ctx, ctx.t("notes-confirm-delete", { number }), {
          inline_keyboard: [
            [
              { text: ctx.t("common-btn-yes"), callback_data: noteCb(number, "delok") },
              { text: ctx.t("common-btn-no"), callback_data: noteCb(number, "card") },
            ],
          ],
        });
        return;
      case "delok": {
        const result = await notes.remove(tenant, number);
        if (!result.ok) {
          await alertError(ctx, result.error);
          return;
        }
        await ctx.answerCallbackQuery({ text: ctx.t("notes-deleted") });
        await renderList(ctx, tenant, "all", 0);
        return;
      }
      default:
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
    }
  });
}
