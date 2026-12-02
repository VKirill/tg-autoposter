import { Composer } from "grammy";

import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { BotContext } from "../../../infrastructure/telegram/index.js";
import { parseCallbackData } from "../../../shared/index.js";
import type { AiShortener } from "../index.js";
import type { LongFormatService } from "../services/long-format-service.js";

export interface LongFormatChooserDeps {
  readonly longFormats: LongFormatService;
  readonly aiShortener: AiShortener;
  readonly i18n: I18n;
  readonly logger: Logger;
}

function localeOf(ctx: BotContext): Locale {
  return ctx.locale;
}

/** Inline chooser shown with a `caption_too_long` validation error. */
export function createLongFormatChooser(deps: LongFormatChooserDeps): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  const log = deps.logger.child({ component: "long-format-chooser" });

  composer.callbackQuery(/^lf\|/, async (ctx) => {
    const parsed = parseCallbackData(ctx.callbackQuery.data);
    if (!parsed) return;
    const postNo = Number(parsed.shortId);
    if (!Number.isInteger(postNo) || !ctx.tenant) return;
    const locale = localeOf(ctx);
    const action = parsed.arg;

    if (action.startsWith("x.")) {
      const format = action.slice(2);
      const key = await deps.longFormats.disabledReason(ctx.tenant, postNo, format);
      log.debug({ format, reason: key }, "long format unavailable");
      await ctx.answerCallbackQuery({ text: deps.i18n.t(locale, key), show_alert: true });
      return;
    }

    const result =
      action === "lp"
        ? await deps.longFormats.chooseLinkPreview(ctx.tenant, postNo)
        : action === "rc"
          ? await deps.longFormats.chooseRich(ctx.tenant, postNo)
          : action === "ed"
            ? await deps.longFormats.chooseEdit(ctx.tenant, postNo)
            : action === "ai"
              ? await deps.longFormats.chooseAi(ctx.tenant, postNo)
              : action === "off"
                ? await deps.longFormats.off(ctx.tenant, postNo)
                : null;
    if (!result) return;
    if (!result.ok) {
      await ctx.answerCallbackQuery({
        text: deps.i18n.t(locale, "posts-error-not-found"),
        show_alert: true,
      });
      return;
    }
    const text = deps.i18n.t(locale, result.value.key, result.value.params ?? {});
    if (result.value.key === "templates-long-edit-hint") await ctx.reply(text);
    else await ctx.answerCallbackQuery({ text });
  });

  return composer;
}
