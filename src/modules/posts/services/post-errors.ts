import type { I18nParams } from "../../../infrastructure/i18n/index.js";
import { DomainError, type DomainErrorParams } from "../../../shared/index.js";

/** Expected post errors; `messageKey` is a `posts.ftl` key. */
export const postErrors = {
  notFound: () => new DomainError("post_not_found", "posts-error-not-found"),
  forbidden: () => new DomainError("post_forbidden", "posts-error-forbidden"),
  contentInvalid: () => new DomainError("post_content_invalid", "posts-error-content-invalid"),
  /** A rendered-content issue (e.g. the signature made the caption too long), shown with its text. */
  renderIssue: (issue: { code: string; params: Readonly<Record<string, number>> }) =>
    new DomainError("post_content_invalid", `posts-issue-${issue.code}`, { ...issue.params }),
  wrongStatus: (params: DomainErrorParams = {}) =>
    new DomainError("post_wrong_status", "posts-error-wrong-status", params),
} as const;

/**
 * Domain error params as message params (booleans become text). A `reason`
 * holds a failure code and becomes the `posts-fail-<code>` text when `t` is given.
 */
export function errorParams(error: DomainError, t?: (key: string) => string): I18nParams {
  return Object.fromEntries(
    Object.entries(error.params).map(([key, value]) => {
      if (key === "reason" && t && typeof value === "string") {
        return [key, t(`posts-fail-${value}`)];
      }
      return [key, typeof value === "boolean" ? String(value) : value];
    }),
  );
}

/** Scheduling and slot errors (Task 21). */
export const scheduleErrors = {
  channelMissing: () => new DomainError("post_channel_missing", "posts-error-channel-missing"),
  inPast: () => new DomainError("schedule_in_past", "posts-error-in-past"),
  tooFar: () => new DomainError("schedule_too_far", "posts-error-too-far"),
  inProgress: () => new DomainError("post_publishing_in_progress", "posts-error-in-progress"),
  slotsEmpty: () => new DomainError("slots_empty", "posts-slots-empty"),
  slotsFull: () => new DomainError("slots_full", "posts-slots-full"),
  slotsLimit: () => new DomainError("slots_limit", "posts-slots-limit"),
  slotSpecInvalid: () => new DomainError("slot_spec_invalid", "posts-slot-spec-invalid"),
} as const;
