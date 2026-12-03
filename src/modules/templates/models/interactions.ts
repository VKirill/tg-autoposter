import { err, ok, type Result } from "../../../shared/index.js";
import { BUTTON_TEXT_MAX } from "./template-values.js";

export const QUIZ_OPTIONS_MIN = 2;
export const QUIZ_OPTIONS_MAX = 8;
export const QUIZ_OPTION_MAX = 40;
export const QUIZ_EXPLANATION_MAX = 150;
/** Telegram limit of an `answerCallbackQuery` text, in UTF-16 units. */
export const CALLBACK_ALERT_MAX = 200;

/** One option per line; blank lines are ignored. */
export function parseQuizOptions(input: string): Result<string[], "quiz_options_invalid"> {
  const options = input
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const valid =
    options.length >= QUIZ_OPTIONS_MIN &&
    options.length <= QUIZ_OPTIONS_MAX &&
    options.every((option) => [...option].length <= QUIZ_OPTION_MAX);
  return valid ? ok(options) : err("quiz_options_invalid");
}

/** `-` means "none"; otherwise up to 150 characters. */
export function parseQuizExplanation(
  input: string,
): Result<string | null, "quiz_explanation_invalid"> {
  const text = input.trim();
  if (text === "-" || text === "") return ok(null);
  return [...text].length <= QUIZ_EXPLANATION_MAX ? ok(text) : err("quiz_explanation_invalid");
}

/** `-` keeps the default label; otherwise a button text of up to 64 characters. */
export function parseHiddenButtonText(
  input: string,
  fallback: string,
): Result<string, "hidden_button_invalid"> {
  const text = input.trim();
  if (text === "-" || text === "") return ok(fallback);
  return [...text].length <= BUTTON_TEXT_MAX ? ok(text) : err("hidden_button_invalid");
}

/** Cuts a callback alert to 200 UTF-16 units, ending with `…`. */
export function truncateAlert(text: string): string {
  if (text.length <= CALLBACK_ALERT_MAX) return text;
  let cut = text.slice(0, CALLBACK_ALERT_MAX - 1);
  // Do not leave half of a surrogate pair.
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}
