import type { InlineKeyboardButton } from "grammy/types";

import { encodeCallbackData } from "../../../shared/index.js";
import {
  DELETE_WINDOW_MINUTES,
  formatDurationKey,
  formatPresetDurationKey,
} from "../models/post-lifecycle.js";
import type { PostOptions } from "../models/post-options.js";
import type { Translate } from "../services/preview-service.js";

/** `12 h`, `7 d`; the delete preset 2870 reads `48 h (47:50)`. */
export function durationLabel(t: Translate, minutes: number): string {
  if (minutes === DELETE_WINDOW_MINUTES) return t("posts-duration-delete-48h");
  const { key, value } = formatDurationKey(minutes);
  return t(key, { value });
}

export function presetDurationLabel(t: Translate, minutes: number): string {
  const { key, value } = formatPresetDurationKey(minutes);
  return t(key, { value });
}

export function pinButtonText(t: Translate, options: PostOptions): string {
  if (options.pin !== true) return `📌 ${t("posts-pin-none")}`;
  if (!options.unpinAfterMinutes) return `📌 ${t("posts-pin-forever-value")}`;
  return `📌 ${t("posts-pin-for-value", { duration: presetDurationLabel(t, options.unpinAfterMinutes) })}`;
}

export function deleteButtonText(t: Translate, options: PostOptions): string {
  if (!options.deleteAfterMinutes) return `⏳ ${t("posts-delete-none")}`;
  if (options.deleteAfterMinutes <= DELETE_WINDOW_MINUTES) {
    return `⏳ ${t("posts-delete-after-value", { duration: presetDurationLabel(t, options.deleteAfterMinutes) })}`;
  }
  return `⏳ ${t("posts-delete-after-reminder-value", { duration: presetDurationLabel(t, options.deleteAfterMinutes) })}`;
}

export function lifecycleButtons(
  t: Translate,
  postNumber: number,
  options: PostOptions,
  origin: "menu" | "card",
): InlineKeyboardButton[] {
  const suffix = origin === "menu" ? "m" : "c";
  return [
    {
      text: deleteButtonText(t, options),
      callback_data: encodeCallbackData("po", postNumber, `dm.${suffix}`),
    },
    {
      text: pinButtonText(t, options),
      callback_data: encodeCallbackData("po", postNumber, `pm.${suffix}`),
    },
  ];
}

export function lifecycleSummary(t: Translate, options: PostOptions): string[] {
  const lines: string[] = [];
  if (options.pin === true) {
    if (options.unpinAfterMinutes) {
      lines.push(
        `– ${t("posts-pin-for-value", { duration: presetDurationLabel(t, options.unpinAfterMinutes) })}`,
      );
    } else {
      lines.push(`– ${t("posts-pin-forever-value")}`);
    }
  }
  if (options.deleteAfterMinutes) {
    if (options.deleteAfterMinutes <= DELETE_WINDOW_MINUTES) {
      lines.push(
        `– ${t("posts-delete-after-value", { duration: presetDurationLabel(t, options.deleteAfterMinutes) })}`,
      );
    } else {
      lines.push(
        `– ${t("posts-delete-after-reminder-value", { duration: presetDurationLabel(t, options.deleteAfterMinutes) })}`,
      );
    }
  }
  return lines;
}
