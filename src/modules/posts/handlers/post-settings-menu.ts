import type { Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import {
  backRow,
  mainMenuRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type DomainError, type TenantContext } from "../../../shared/index.js";
import {
  DELETE_PRESETS_MINUTES,
  PIN_PRESETS_MINUTES,
  type LifecycleIssue,
  type LifecycleWarning,
} from "../models/post-lifecycle.js";
import type { PostOptions } from "../models/post-options.js";
import type { TopicView } from "../../channels/index.js";
import type { PostOptionsPatch } from "../services/lifecycle-service.js";
import type { PostCard } from "../services/post-query-service.js";
import type { PostHandlerDeps } from "./composer.js";
import type {
  DurationConversationArg,
  DurationField,
  LifecycleOrigin,
} from "./conversations/duration-input.js";
import { DURATION_CONVERSATION } from "./conversations/duration-input.js";
import { deleteButtonText, pinButtonText, presetDurationLabel } from "./lifecycle-labels.js";
import { renderPostCard } from "./post-card.js";
import { alertError, postCb, renderDraftMenu, showMenu } from "./post-menu.js";

export type { LifecycleOrigin } from "./conversations/duration-input.js";

export const SETTINGS_CALLBACK = /^po\|(\d+)\|(.+)$/;

type T = BotContext["t"];

const settingsCb = (postNumber: number, arg: string) => encodeCallbackData("po", postNumber, arg);

function originSuffix(origin: LifecycleOrigin): string {
  if (origin === "menu") return ".m";
  if (origin === "card") return ".c";
  return "";
}

function originBackTarget(postNumber: number, origin: LifecycleOrigin): string {
  if (origin === "menu") return postCb(postNumber, "menu");
  if (origin === "card") return postCb(postNumber, "card");
  return settingsCb(postNumber, "menu");
}

function chunkGrid<A>(items: readonly A[], size: number): A[][] {
  const rows: A[][] = [];
  for (let i = 0; i < items.length; i += size) {
    rows.push(items.slice(i, i + size));
  }
  return rows;
}

function manualButtonText(
  t: T,
  current: number | null | undefined,
  presets: readonly number[],
  active: boolean,
): string {
  if (active && typeof current === "number" && !presets.includes(current)) {
    return `✅ ${presetDurationLabel(t, current)} · ${t("posts-picker-manual")}`;
  }
  return t("posts-picker-manual");
}

/** Extra rows Tasks 27-28 add (silent, protect, topic, repeat). */
export type SettingsRows = (
  t: T,
  postNumber: number,
  options: PostOptions,
) => InlineKeyboardButton[][];

/** Channel facts the menu needs: forums get a topic row. */
export interface SettingsChannelInfo {
  readonly forum: boolean;
  /** Label of the chosen topic, or null for General. */
  readonly topicLabel: string | null;
}

export function settingsView(
  t: T,
  postNumber: number,
  options: PostOptions,
  extraRows: readonly SettingsRows[] = [],
  channel: SettingsChannelInfo = { forum: false, topicLabel: null },
): { text: string; reply_markup: InlineKeyboardMarkup } {
  const lines = [t("posts-settings-title", { postNo: postNumber })];
  const rows: InlineKeyboardButton[][] = [
    [{ text: pinButtonText(t, options), callback_data: settingsCb(postNumber, "pm") }],
    [{ text: deleteButtonText(t, options), callback_data: settingsCb(postNumber, "dm") }],
  ];
  rows.push([
    {
      text: t(options.silent ? "posts-options-silent-on" : "posts-options-silent-off"),
      callback_data: settingsCb(postNumber, "sil"),
    },
    {
      text: t(options.protect ? "posts-options-protect-on" : "posts-options-protect-off"),
      callback_data: settingsCb(postNumber, "prt"),
    },
  ]);
  rows.push([
    {
      text: t(
        options.templateEnabled === false
          ? "posts-options-template-off"
          : "posts-options-template-on",
      ),
      callback_data: settingsCb(postNumber, "tpl"),
    },
  ]);
  if (channel.forum) {
    rows.push([
      {
        text: t("posts-options-topic", {
          topic: channel.topicLabel ?? t("posts-options-topic-general"),
        }),
        callback_data: settingsCb(postNumber, "tp"),
      },
    ]);
  }
  for (const extra of extraRows) rows.push(...extra(t, postNumber, options));
  rows.push([{ text: t("posts-settings-back"), callback_data: settingsCb(postNumber, "back") }]);
  return {
    text: lines.join("\n"),
    reply_markup: { inline_keyboard: rows.filter((r) => r.length > 0) },
  };
}

export function pinScreenView(
  t: T,
  postNumber: number,
  options: PostOptions,
  origin: LifecycleOrigin,
): { text: string; reply_markup: InlineKeyboardMarkup } {
  const sfx = originSuffix(origin);
  const mark = (selected: boolean, text: string) => (selected ? `✅ ${text}` : text);
  const pinned = options.pin === true;
  const rows: InlineKeyboardButton[][] = [
    [
      {
        text: mark(pinned && !options.unpinAfterMinutes, t("posts-pin-forever")),
        callback_data: settingsCb(postNumber, `pf${sfx}`),
      },
      {
        text: mark(!pinned, t("posts-pin-none")),
        callback_data: settingsCb(postNumber, `p0${sfx}`),
      },
    ],
    ...chunkGrid(
      PIN_PRESETS_MINUTES.map((minutes) => ({
        text: mark(
          pinned && options.unpinAfterMinutes === minutes,
          t("posts-pin-preset", { duration: presetDurationLabel(t, minutes) }),
        ),
        callback_data: settingsCb(postNumber, `pn.${minutes}${sfx}`),
      })),
      4,
    ),
    [
      {
        text: manualButtonText(t, options.unpinAfterMinutes, PIN_PRESETS_MINUTES, pinned),
        callback_data: settingsCb(postNumber, `un.c${sfx}`),
      },
    ],
    backRow(t, originBackTarget(postNumber, origin)),
  ];
  return { text: t("posts-pin-screen"), reply_markup: { inline_keyboard: rows } };
}

export function deleteScreenView(
  t: T,
  postNumber: number,
  options: PostOptions,
  origin: LifecycleOrigin,
): { text: string; reply_markup: InlineKeyboardMarkup } {
  const sfx = originSuffix(origin);
  const mark = (selected: boolean, text: string) => (selected ? `✅ ${text}` : text);
  const rows: InlineKeyboardButton[][] = [
    ...chunkGrid(
      DELETE_PRESETS_MINUTES.map((minutes) => ({
        text: mark(options.deleteAfterMinutes === minutes, presetDurationLabel(t, minutes)),
        callback_data: settingsCb(postNumber, `dl.${minutes}${sfx}`),
      })),
      4,
    ),
    [
      {
        text: mark(!options.deleteAfterMinutes, t("posts-delete-none")),
        callback_data: settingsCb(postNumber, `dl.0${sfx}`),
      },
    ],
    [
      {
        text: manualButtonText(t, options.deleteAfterMinutes, DELETE_PRESETS_MINUTES, true),
        callback_data: settingsCb(postNumber, `dl.c${sfx}`),
      },
    ],
    backRow(t, originBackTarget(postNumber, origin)),
  ];
  return { text: t("posts-delete-screen"), reply_markup: { inline_keyboard: rows } };
}

export function issueText(t: T, issues: readonly LifecycleIssue[]): string {
  return issues
    .map((issue) =>
      issue.code === "lifecycle_minutes_out_of_range"
        ? t("posts-lifecycle-issue-lifecycle-minutes-out-of-range", {
            min: issue.min,
            max: issue.max,
          })
        : t("posts-lifecycle-issue-unpin-requires-pin"),
    )
    .join("\n");
}

export function warningText(t: T, warnings: readonly LifecycleWarning[]): string {
  return warnings.map((w) => t(`posts-lifecycle-warning-${w.replaceAll("_", "-")}`)).join("\n");
}

function isIssueList(error: LifecycleIssue[] | DomainError): error is LifecycleIssue[] {
  return Array.isArray(error);
}

function stripOrigin(rawArg: string): { base: string; origin: LifecycleOrigin } {
  if (rawArg === "un.c" || rawArg === "dl.c") return { base: rawArg, origin: "settings" };
  if (rawArg === "un.c.m" || rawArg === "dl.c.m") {
    return { base: rawArg.slice(0, -2), origin: "menu" };
  }
  if (rawArg === "un.c.c" || rawArg === "dl.c.c") {
    return { base: rawArg.slice(0, -2), origin: "card" };
  }
  if (rawArg.endsWith(".m")) return { base: rawArg.slice(0, -2), origin: "menu" };
  if (rawArg.endsWith(".c")) return { base: rawArg.slice(0, -2), origin: "card" };
  return { base: rawArg, origin: "settings" };
}

export type SettingsMenuDeps = PostHandlerDeps;

export const TOPIC_CALLBACK = /^pt\|(\d+)\|(.+)$/;
const TOPICS_PER_PAGE = 8;
const topicCb = (postNumber: number, arg: string) => encodeCallbackData("pt", postNumber, arg);

function topicLabel(t: T, topic: TopicView): string {
  return topic.name ?? t("channels-topic-unnamed", { threadId: topic.threadId });
}

async function channelInfo(
  ctx: BotConversationContext,
  deps: SettingsMenuDeps,
  tenant: TenantContext,
  card: PostCard,
): Promise<SettingsChannelInfo> {
  if (card.channel?.kind !== "forum") return { forum: false, topicLabel: null };
  const threadId = card.post.options.topicThreadId;
  if (typeof threadId !== "number") return { forum: true, topicLabel: null };
  const topics = await deps.channels.listTopics(tenant, card.channel.id);
  const topic = topics.find((item) => item.threadId === threadId) ?? { threadId, name: null };
  return { forum: true, topicLabel: topicLabel(ctx.t, topic) };
}

export async function renderLifecycleOrigin(
  ctx: BotConversationContext,
  deps: SettingsMenuDeps,
  tenant: TenantContext,
  postNumber: number,
  origin: LifecycleOrigin,
): Promise<void> {
  if (origin === "menu") {
    const loaded = await deps.drafts.loadPostByNumber(tenant, postNumber);
    if (loaded && ["draft", "failed", "cancelled"].includes(loaded.post.status)) {
      await renderDraftMenu(ctx, deps, loaded);
      return;
    }
    await renderPostCard(ctx, deps, tenant, postNumber);
    return;
  }
  if (origin === "card") {
    await renderPostCard(ctx, deps, tenant, postNumber);
    return;
  }
  await renderPostSettingsMenu(ctx, deps, tenant, postNumber);
}

/** The settings screen of one post; shared by menu actions and dialog cancellation. */
export async function renderPostSettingsMenu(
  ctx: BotConversationContext,
  deps: SettingsMenuDeps,
  tenant: TenantContext,
  postNumber: number,
): Promise<void> {
  const card = await deps.queries.getCard(tenant, postNumber);
  if (!card) {
    await showMenu(ctx, ctx.t("posts-error-not-found"), {
      inline_keyboard: [mainMenuRow(ctx.t)],
    });
    return;
  }
  const info = await channelInfo(ctx, deps, tenant, card);
  const view = settingsView(
    ctx.t,
    postNumber,
    card.post.options,
    deps.extraSettingsRows ?? [],
    info,
  );
  await showMenu(ctx, view.text, view.reply_markup);
}

/** `po|<n>|…`: the post settings submenu. */
export function registerPostSettingsMenu(
  composer: Composer<BotContext>,
  deps: SettingsMenuDeps,
): void {
  const render = (ctx: BotContext, tenant: TenantContext, postNumber: number) =>
    renderPostSettingsMenu(ctx, deps, tenant, postNumber);

  async function renderTopics(
    ctx: BotContext,
    tenant: TenantContext,
    card: PostCard,
    page: number,
  ): Promise<void> {
    const n = card.post.number;
    const topics = card.channel ? await deps.channels.listTopics(tenant, card.channel.id) : [];
    const pages = Math.max(1, Math.ceil(topics.length / TOPICS_PER_PAGE));
    const current = Math.min(Math.max(0, page), pages - 1);
    const chosen = card.post.options.topicThreadId ?? null;
    const mark = (selected: boolean, text: string) => (selected ? "✅ " + text : text);
    const rows: InlineKeyboardButton[][] = [
      [
        {
          text: mark(chosen === null, ctx.t("posts-options-topic-general")),
          callback_data: topicCb(n, "0"),
        },
      ],
      ...topics.slice(current * TOPICS_PER_PAGE, (current + 1) * TOPICS_PER_PAGE).map((topic) => [
        {
          text: mark(chosen === topic.threadId, topicLabel(ctx.t, topic)),
          callback_data: topicCb(n, String(topic.threadId)),
        },
      ]),
    ];
    const paging: InlineKeyboardButton[] = [];
    if (current > 0) paging.push({ text: "◀️", callback_data: topicCb(n, "p." + (current - 1)) });
    if (current < pages - 1) {
      paging.push({ text: "▶️", callback_data: topicCb(n, "p." + (current + 1)) });
    }
    rows.push(paging);
    rows.push([{ text: ctx.t("posts-settings-back"), callback_data: settingsCb(n, "menu") }]);
    const hint =
      topics.length === 0 ? ctx.t("channels-topics-empty") : ctx.t("channels-topics-hint");
    await showMenu(ctx, hint, { inline_keyboard: rows.filter((row) => row.length > 0) });
  }

  async function apply(
    ctx: BotContext,
    tenant: TenantContext,
    postId: string,
    postNumber: number,
    patch: PostOptionsPatch,
    origin: LifecycleOrigin = "settings",
  ): Promise<boolean> {
    const result = await deps.lifecycle.updatePostOptions(tenant, postId, patch);
    if (!result.ok) {
      if (isIssueList(result.error)) {
        await ctx.answerCallbackQuery({ text: issueText(ctx.t, result.error), show_alert: true });
      } else {
        await alertError(ctx, result.error);
      }
      return false;
    }
    const { warnings } = result.value;
    if (warnings.length > 0) {
      await ctx.answerCallbackQuery({ text: warningText(ctx.t, warnings), show_alert: true });
    } else {
      await ctx.answerCallbackQuery();
    }
    await renderLifecycleOrigin(ctx, deps, tenant, postNumber, origin);
    return true;
  }

  composer.callbackQuery(TOPIC_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    if (!tenant) return next();
    const postNumber = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";
    const card = await deps.queries.getCard(tenant, postNumber);
    if (!card || card.channel?.kind !== "forum") {
      await ctx.answerCallbackQuery({ text: ctx.t("posts-error-not-found"), show_alert: true });
      return;
    }
    const page = /^p\.(\d+)$/.exec(arg);
    if (page) {
      await ctx.answerCallbackQuery();
      await renderTopics(ctx, tenant, card, Number(page[1]));
      return;
    }
    if (!/^\d+$/.test(arg)) return next();
    const threadId = Number(arg);
    await apply(ctx, tenant, card.post.id, postNumber, {
      topicThreadId: threadId === 0 ? null : threadId,
    });
  });

  composer.callbackQuery(SETTINGS_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    if (!tenant) return next();
    const postNumber = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";
    const card = await deps.queries.getCard(tenant, postNumber);
    if (!card) {
      await ctx.answerCallbackQuery({ text: ctx.t("posts-error-not-found"), show_alert: true });
      return;
    }
    const { post } = card;
    if (arg === "menu") {
      await ctx.answerCallbackQuery();
      await render(ctx, tenant, postNumber);
      return;
    }
    if (arg === "sil" || arg === "prt") {
      const key = arg === "sil" ? "silent" : "protect";
      await apply(ctx, tenant, post.id, postNumber, { [key]: post.options[key] !== true });
      return;
    }
    if (arg === "tpl") {
      await apply(ctx, tenant, post.id, postNumber, {
        templateEnabled: post.options.templateEnabled === false,
      });
      return;
    }
    if (arg === "tp") {
      await ctx.answerCallbackQuery();
      await renderTopics(ctx, tenant, card, 0);
      return;
    }
    if (arg === "back") {
      await ctx.answerCallbackQuery();
      await renderPostCard(ctx, deps, tenant, postNumber);
      return;
    }
    if (arg === "pin") {
      await apply(ctx, tenant, post.id, postNumber, { pin: post.options.pin !== true });
      return;
    }

    const { base, origin } = stripOrigin(arg);
    const logFields = {
      tenantId: tenant.tenantId,
      botId: tenant.botId,
      postNo: postNumber,
      origin,
    };

    if (base === "pm") {
      ctx.log.debug({ ...logFields, screen: "pin" }, "lifecycle screen");
      await ctx.answerCallbackQuery();
      const view = pinScreenView(ctx.t, postNumber, post.options, origin);
      await showMenu(ctx, view.text, view.reply_markup);
      return;
    }
    if (base === "dm") {
      ctx.log.debug({ ...logFields, screen: "delete" }, "lifecycle screen");
      await ctx.answerCallbackQuery();
      const view = deleteScreenView(ctx.t, postNumber, post.options, origin);
      await showMenu(ctx, view.text, view.reply_markup);
      return;
    }
    if (base === "pf") {
      const ok = await apply(
        ctx,
        tenant,
        post.id,
        postNumber,
        { pin: true, unpinAfterMinutes: null },
        origin,
      );
      if (ok)
        ctx.log.info({ ...logFields, field: "pin", minutes: null }, "lifecycle option chosen");
      return;
    }
    if (base === "p0") {
      const ok = await apply(ctx, tenant, post.id, postNumber, { pin: false }, origin);
      if (ok) ctx.log.info({ ...logFields, field: "pin", minutes: 0 }, "lifecycle option chosen");
      return;
    }
    if (base === "un.c" || base === "dl.c") {
      const field: DurationField = base === "un.c" ? "unpinAfterMinutes" : "deleteAfterMinutes";
      await ctx.answerCallbackQuery();
      const conversationArg: DurationConversationArg = {
        postId: post.id,
        postNumber,
        field,
        origin,
        locale: ctx.locale,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        role: tenant.role,
      };
      await ctx.conversation.enter(DURATION_CONVERSATION, conversationArg);
      return;
    }
    const pnMatch = /^pn\.(\d+)$/.exec(base);
    if (pnMatch) {
      const minutes = Number(pnMatch[1]);
      if (!(PIN_PRESETS_MINUTES as readonly number[]).includes(minutes)) {
        ctx.log.warn(
          { tenantId: tenant.tenantId, botId: tenant.botId, postNo: postNumber, arg },
          "lifecycle arg rejected",
        );
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
        return;
      }
      const ok = await apply(
        ctx,
        tenant,
        post.id,
        postNumber,
        { pin: true, unpinAfterMinutes: minutes },
        origin,
      );
      if (ok) {
        ctx.log.info(
          { ...logFields, field: "unpinAfterMinutes", minutes },
          "lifecycle option chosen",
        );
      }
      return;
    }
    const dlMatch = /^dl\.(\d+)$/.exec(base);
    if (dlMatch) {
      const raw = Number(dlMatch[1]);
      if (raw !== 0 && !(DELETE_PRESETS_MINUTES as readonly number[]).includes(raw)) {
        ctx.log.warn(
          { tenantId: tenant.tenantId, botId: tenant.botId, postNo: postNumber, arg },
          "lifecycle arg rejected",
        );
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
        return;
      }
      const minutes = raw === 0 ? null : raw;
      const ok = await apply(
        ctx,
        tenant,
        post.id,
        postNumber,
        { deleteAfterMinutes: minutes },
        origin,
      );
      if (ok) {
        ctx.log.info(
          { ...logFields, field: "deleteAfterMinutes", minutes },
          "lifecycle option chosen",
        );
      }
      return;
    }
    const unMatch = /^un\.(\d+)$/.exec(base);
    if (unMatch) {
      const raw = Number(unMatch[1]);
      if (raw !== 0 && !(PIN_PRESETS_MINUTES as readonly number[]).includes(raw)) {
        ctx.log.warn(
          { tenantId: tenant.tenantId, botId: tenant.botId, postNo: postNumber, arg },
          "lifecycle arg rejected",
        );
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
        return;
      }
      const minutes = raw === 0 ? null : raw;
      const ok = await apply(
        ctx,
        tenant,
        post.id,
        postNumber,
        { unpinAfterMinutes: minutes },
        origin,
      );
      if (ok) {
        ctx.log.info(
          { ...logFields, field: "unpinAfterMinutes", minutes },
          "lifecycle option chosen",
        );
      }
      return;
    }

    ctx.log.warn(
      { tenantId: tenant.tenantId, botId: tenant.botId, postNo: postNumber, arg },
      "lifecycle arg rejected",
    );
    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}
