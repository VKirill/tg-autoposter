import type { Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import {
  mainMenuRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type DomainError, type TenantContext } from "../../../shared/index.js";
import {
  DELETE_PRESETS_MINUTES,
  DELETE_WINDOW_MINUTES,
  UNPIN_PRESETS_MINUTES,
  formatDurationKey,
  type LifecycleIssue,
  type LifecycleWarning,
} from "../models/post-lifecycle.js";
import type { PostOptions } from "../models/post-options.js";
import type { TopicView } from "../../channels/index.js";
import type { LifecycleService, PostOptionsPatch } from "../services/lifecycle-service.js";
import type { PostCard } from "../services/post-query-service.js";
import type { PostHandlerDeps } from "./composer.js";
import type { DurationConversationArg, DurationField } from "./conversations/duration-input.js";
import { DURATION_CONVERSATION } from "./conversations/duration-input.js";
import { renderPostCard } from "./post-card.js";
import { alertError, showMenu } from "./post-menu.js";

export const SETTINGS_CALLBACK = /^po\|(\d+)\|(.+)$/;

type T = BotContext["t"];

const settingsCb = (postNumber: number, arg: string) => encodeCallbackData("po", postNumber, arg);

/** `12 h`, `7 d`; the delete preset 2870 reads `48 h (47:50)`. */
export function durationLabel(t: T, minutes: number): string {
  if (minutes === DELETE_WINDOW_MINUTES) return t("posts-duration-delete-48h");
  const { key, value } = formatDurationKey(minutes);
  return t(key, { value });
}

function presetRow(
  t: T,
  postNumber: number,
  prefix: "un" | "dl",
  presets: readonly number[],
  current: number | null | undefined,
): InlineKeyboardButton[][] {
  const mark = (selected: boolean, text: string) => (selected ? `✅ ${text}` : text);
  const presetButtons = presets.map((minutes) => ({
    text: mark(current === minutes, durationLabel(t, minutes)),
    callback_data: settingsCb(postNumber, `${prefix}.${minutes}`),
  }));
  const custom =
    typeof current === "number" && !presets.includes(current)
      ? `✅ ${durationLabel(t, current)}`
      : t("posts-settings-custom");
  return [
    presetButtons.slice(0, 3),
    presetButtons.slice(3),
    [
      {
        text: mark(current === null || current === undefined, t("posts-settings-off")),
        callback_data: settingsCb(postNumber, `${prefix}.0`),
      },
      { text: custom, callback_data: settingsCb(postNumber, `${prefix}.c`) },
    ],
  ];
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
  const pinned = options.pin === true;
  const lines = [t("posts-settings-title", { postNo: postNumber })];
  const rows: InlineKeyboardButton[][] = [
    [
      {
        text: t(pinned ? "posts-settings-pin-on" : "posts-settings-pin-off"),
        callback_data: settingsCb(postNumber, "pin"),
      },
    ],
  ];
  if (pinned) {
    lines.push(
      `${t("posts-settings-unpin-label")} ${
        options.unpinAfterMinutes
          ? durationLabel(t, options.unpinAfterMinutes)
          : t("posts-settings-off")
      }`,
    );
    rows.push(...presetRow(t, postNumber, "un", UNPIN_PRESETS_MINUTES, options.unpinAfterMinutes));
  }
  lines.push(
    `${t("posts-settings-delete-label")} ${
      options.deleteAfterMinutes
        ? durationLabel(t, options.deleteAfterMinutes)
        : t("posts-settings-off")
    }`,
  );
  rows.push(...presetRow(t, postNumber, "dl", DELETE_PRESETS_MINUTES, options.deleteAfterMinutes));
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

/** Parses `un.<n|0|c>` / `dl.<n|0|c>`; null for anything else. */
function parseDurationArg(arg: string): { field: DurationField; value: number | "custom" } | null {
  const match = /^(un|dl)\.(c|\d+)$/.exec(arg);
  if (!match) return null;
  const field: DurationField = match[1] === "un" ? "unpinAfterMinutes" : "deleteAfterMinutes";
  return { field, value: match[2] === "c" ? "custom" : Number(match[2]) };
}

export interface SettingsMenuDeps extends Pick<PostHandlerDeps, "queries" | "channels"> {
  readonly lifecycle: LifecycleService;
  readonly extraSettingsRows?: readonly SettingsRows[];
}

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
  ): Promise<void> {
    const result = await deps.lifecycle.updatePostOptions(tenant, postId, patch);
    if (!result.ok) {
      if (isIssueList(result.error)) {
        await ctx.answerCallbackQuery({ text: issueText(ctx.t, result.error), show_alert: true });
      } else {
        await alertError(ctx, result.error);
      }
      return;
    }
    const { warnings } = result.value;
    if (warnings.length > 0) {
      await ctx.answerCallbackQuery({ text: warningText(ctx.t, warnings), show_alert: true });
    } else {
      await ctx.answerCallbackQuery();
    }
    await render(ctx, tenant, postNumber);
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
    const duration = parseDurationArg(arg);
    if (!duration) return next();
    if (duration.value === "custom") {
      await ctx.answerCallbackQuery();
      const conversationArg: DurationConversationArg = {
        postId: post.id,
        postNumber,
        field: duration.field,
        locale: ctx.locale,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        role: tenant.role,
      };
      await ctx.conversation.enter(DURATION_CONVERSATION, conversationArg);
      return;
    }
    const minutes = duration.value === 0 ? null : duration.value;
    await apply(ctx, tenant, post.id, postNumber, { [duration.field]: minutes });
  });
}
