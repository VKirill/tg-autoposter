import { DateTime } from "luxon";
import type { Composer } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import {
  mainMenuRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import { wallClockTime, type RepeatIssueCode, type RepeatRule } from "../models/repeat-rule.js";
import type { PostRow } from "../schema.js";
import type { PostQueryService } from "../services/post-query-service.js";
import type { RepeatService } from "../services/repeat-service.js";
import type { RepeatConversationArg } from "./conversations/repeat-input.js";
import { REPEAT_CONVERSATION } from "./conversations/repeat-input.js";
import { formatWhen } from "./format.js";
import { alertError, showMenu } from "./post-menu.js";
import type { SettingsRows } from "./post-settings-menu.js";

export const REPEAT_CALLBACK = /^rp\|(\d+)\|(.+)$/;

type T = BotContext["t"];

const repeatCb = (postNumber: number, arg: string) => encodeCallbackData("rp", postNumber, arg);

function weekdayList(t: T, mask: number): string {
  const days: string[] = [];
  for (let bit = 0; bit < 7; bit += 1) {
    if (mask & (1 << bit)) days.push(t("posts-weekday-short", { day: bit }));
  }
  return days.join(", ");
}

/** `Every day at 09:00, until 31.12.2026` (localized). */
export function ruleText(t: T, rule: RepeatRule): string {
  let text: string;
  switch (rule.kind) {
    case "every_hours":
      text = t("posts-repeat-every-hours", { hours: rule.hours });
      break;
    case "every_days":
      text =
        rule.days === 1
          ? t("posts-repeat-daily", { time: rule.time })
          : t("posts-repeat-every-days", { days: rule.days, time: rule.time });
      break;
    case "weekdays":
      text = t("posts-repeat-weekdays", { days: weekdayList(t, rule.mask), time: rule.time });
      break;
  }
  const limits = [
    rule.until
      ? t("posts-repeat-until", { date: DateTime.fromISO(rule.until).toFormat("dd.LL.yyyy") })
      : null,
    rule.maxCount !== undefined ? t("posts-repeat-count", { count: rule.maxCount }) : null,
  ].filter((part): part is string => part !== null);
  return [text, ...limits].join(", ");
}

export function repeatIssueText(t: T, issues: readonly RepeatIssueCode[]): string {
  return issues.map((code) => t(`posts-repeat-issue-${code.replaceAll("_", "-")}`)).join("\n");
}

/** The `🔁 Repeat` row of the post settings menu (only on original posts). */
export const repeatSettingsRow: SettingsRows = (t, postNumber, options) => [
  [
    {
      text: options.repeat
        ? `${t("posts-repeat-button")}: ${ruleText(t, options.repeat)}`
        : t("posts-repeat-button"),
      callback_data: repeatCb(postNumber, "menu"),
    },
  ],
];

function weekdayPicker(t: T, postNumber: number, mask: number): InlineKeyboardButton[][] {
  const toggles = Array.from({ length: 7 }, (_, bit) => ({
    text: `${mask & (1 << bit) ? "✅ " : ""}${t("posts-weekday-short", { day: bit })}`,
    callback_data: repeatCb(postNumber, `wd.${bit}.${mask}`),
  }));
  const rows: InlineKeyboardButton[][] = [toggles.slice(0, 4), toggles.slice(4)];
  if (mask > 0) {
    rows.push([
      { text: t("posts-repeat-save"), callback_data: repeatCb(postNumber, `ws.${mask}`) },
    ]);
  }
  rows.push([{ text: t("posts-settings-back"), callback_data: repeatCb(postNumber, "menu") }]);
  return rows;
}

export interface RepeatMenuDeps {
  readonly repeat: RepeatService;
  readonly queries: Pick<PostQueryService, "getCard">;
}

/** The repeat menu of one post; shared by menu actions and dialog cancellation. */
export async function renderRepeatMenu(
  ctx: BotConversationContext,
  deps: RepeatMenuDeps,
  tenant: TenantContext,
  post: PostRow,
): Promise<void> {
  const n = post.number;
  const lines = [`${ctx.t("posts-repeat-button")} /post${n}`];
  const preview = await deps.repeat.preview(tenant, post);
  if (preview) {
    lines.push(ctx.t("posts-repeat-summary", { rule: ruleText(ctx.t, preview.rule) }));
    if (preview.next.length > 0) {
      const dates = preview.next
        .map((at) => formatWhen(at, ctx.locale, preview.timeZone))
        .join("; ");
      lines.push(ctx.t("posts-repeat-next", { dates }));
    }
  }
  const tz = await deps.repeat.timeZoneOf(tenant, post);
  const time = wallClockTime(post.publishedAt ?? post.publishAt ?? new Date(), tz);
  const rows: InlineKeyboardButton[][] = [
    [{ text: ctx.t("posts-repeat-daily", { time }), callback_data: repeatCb(n, "d1") }],
    [
      {
        text: `${ctx.t("posts-repeat-every-hours", { hours: "N" })}…`,
        callback_data: repeatCb(n, "h.c"),
      },
    ],
    [{ text: ctx.t("posts-repeat-pick-days"), callback_data: repeatCb(n, "w") }],
  ];
  if (post.options.repeat) {
    rows.push(
      [{ text: ctx.t("posts-repeat-limit"), callback_data: repeatCb(n, "lim.c") }],
      [{ text: ctx.t("posts-repeat-off"), callback_data: repeatCb(n, "off") }],
    );
  }
  rows.push([
    { text: ctx.t("posts-settings-back"), callback_data: encodeCallbackData("po", n, "menu") },
  ]);
  await showMenu(ctx, lines.join("\n"), { inline_keyboard: rows });
}

/** Loads a post by number and redraws its repeat menu. */
export async function renderRepeatMenuForPost(
  ctx: BotConversationContext,
  deps: RepeatMenuDeps,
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
  await renderRepeatMenu(ctx, deps, tenant, card.post);
}

/** `rp|<n>|…`: the repeat submenu, weekday picker and custom inputs. */
export function registerRepeatMenu(composer: Composer<BotContext>, deps: RepeatMenuDeps): void {
  const renderMenu = (ctx: BotContext, tenant: TenantContext, post: PostRow) =>
    renderRepeatMenu(ctx, deps, tenant, post);

  async function save(
    ctx: BotContext,
    tenant: TenantContext,
    postNumber: number,
    rule: RepeatRule | null,
  ): Promise<void> {
    const result = await deps.repeat.setRepeat(tenant, postNumber, rule);
    if (!result.ok) {
      if (Array.isArray(result.error)) {
        await ctx.answerCallbackQuery({
          text: repeatIssueText(ctx.t, result.error),
          show_alert: true,
        });
      } else {
        await alertError(ctx, result.error);
      }
      return;
    }
    await ctx.answerCallbackQuery();
    await renderMenu(ctx, tenant, result.value);
  }

  composer.callbackQuery(REPEAT_CALLBACK, async (ctx, next) => {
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
    if (post.parentPostId !== null) {
      await ctx.answerCallbackQuery({
        text: ctx.t("posts-repeat-not-for-child"),
        show_alert: true,
      });
      return;
    }
    const tz = await deps.repeat.timeZoneOf(tenant, post);
    const time = wallClockTime(post.publishedAt ?? post.publishAt ?? new Date(), tz);
    const toggle = /^wd\.([0-6])\.(\d{1,3})$/.exec(arg);
    const saveDays = /^ws\.(\d{1,3})$/.exec(arg);

    if (arg === "menu") {
      await ctx.answerCallbackQuery();
      await renderMenu(ctx, tenant, post);
    } else if (arg === "d1") {
      await save(ctx, tenant, postNumber, { kind: "every_days", days: 1, time });
    } else if (arg === "off") {
      await save(ctx, tenant, postNumber, null);
    } else if (arg === "w") {
      await ctx.answerCallbackQuery();
      const mask = post.options.repeat?.kind === "weekdays" ? post.options.repeat.mask : 0;
      await showMenu(ctx, ctx.t("posts-repeat-pick-days"), {
        inline_keyboard: weekdayPicker(ctx.t, postNumber, mask),
      });
    } else if (toggle) {
      await ctx.answerCallbackQuery();
      const mask = (Number(toggle[2]) ^ (1 << Number(toggle[1]))) & 127;
      await showMenu(ctx, ctx.t("posts-repeat-pick-days"), {
        inline_keyboard: weekdayPicker(ctx.t, postNumber, mask),
      });
    } else if (saveDays) {
      const keep = post.options.repeat;
      await save(ctx, tenant, postNumber, {
        kind: "weekdays",
        mask: Number(saveDays[1]),
        time,
        ...(keep?.until ? { until: keep.until } : {}),
        ...(keep?.maxCount !== undefined ? { maxCount: keep.maxCount } : {}),
      });
    } else if (arg === "h.c" || arg === "lim.c") {
      await ctx.answerCallbackQuery();
      const conversationArg: RepeatConversationArg = {
        mode: arg === "h.c" ? "hours" : "limit",
        postNumber,
        timezone: tz,
        rule: post.options.repeat ?? null,
        locale: ctx.locale,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        role: tenant.role,
      };
      await ctx.conversation.enter(REPEAT_CONVERSATION, conversationArg);
    } else {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
    }
  });
}
