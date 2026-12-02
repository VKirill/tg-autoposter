import type { InlineKeyboardButton } from "grammy/types";

import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { err, ok, type Result } from "../../../shared/index.js";
import type { PostStatus } from "../../posts/index.js";
import { CALLBACK_ALERT_MAX } from "../models/interactions.js";
import { applyVote } from "../models/reactions.js";
import {
  hiddenContentSchema,
  type EntityJson,
  type HiddenContentValue,
} from "../models/template-values.js";
import type { InteractionStore } from "../repositories/interaction-store.js";
import type { PostExtras } from "./template-service.js";

export interface InteractionStats {
  reactions?: { emoji: string; count: number }[];
  hidden?: { clicks: number; users: number };
  quiz?: { total: number; correct: number; perOption: number[] };
}

export interface InteractionService {
  vote(
    tenantId: string,
    postId: string,
    telegramUserId: number,
    index: number,
  ): Promise<Result<{ emoji: string; active: boolean }, "not_ready" | "expired">>;
  reveal(
    tenantId: string,
    postId: string,
    telegramUserId: number,
  ): Promise<Result<{ text: string; entities: readonly EntityJson[]; short: boolean }, "missing">>;
  answer(
    tenantId: string,
    postId: string,
    telegramUserId: number,
    index: number,
  ): Promise<
    Result<
      {
        first: boolean;
        chosen: number;
        chosenText: string;
        correct: boolean;
        correctText: string;
        explanation: string | null;
      },
      "missing" | "expired"
    >
  >;
  stats(tenantId: string, postId: string): Promise<InteractionStats>;
  /** The stored published keyboard belongs to this tenant, chat and message. */
  keyboardMatches(
    tenantId: string,
    postId: string,
    chatId: number,
    messageId: number,
  ): Promise<boolean>;

  /** Setup; the caller already checked the edit permission through the posts API. */
  getSetup(
    tenantId: string,
    postId: string,
  ): Promise<{
    hidden: { buttonText: string } | null;
    quiz: { options: readonly string[]; correctIndex: number; explanation: string | null } | null;
  }>;
  setHidden(
    tenantId: string,
    postId: string,
    buttonText: string,
    content: HiddenContentValue,
  ): Promise<Result<void, "hidden_invalid">>;
  removeHidden(tenantId: string, postId: string): Promise<void>;
  setQuiz(
    tenantId: string,
    postId: string,
    quiz: { options: readonly string[]; correctIndex: number; explanation: string | null },
  ): Promise<Result<void, "quiz_invalid">>;
  removeQuiz(tenantId: string, postId: string): Promise<void>;

  /** Hidden button and quiz options for rendering (`TemplateServiceDeps.extras`). */
  extras(tenantId: string, postId: string): Promise<PostExtras>;
  /** Rows under the draft menu: hidden text and quiz setup. */
  menuRows(input: {
    tenantId: string;
    postId: string;
    postNumber: number;
    status: PostStatus;
    locale: string;
  }): Promise<InlineKeyboardButton[][]>;
  /** Lines on the post card: reaction, hidden text and quiz statistics. */
  cardLines(input: { tenantId: string; postId: string; locale: string }): Promise<string[]>;
}

export interface InteractionServiceDeps {
  readonly store: InteractionStore;
  readonly i18n: I18n;
  readonly logger: Logger;
}

const EDITABLE: readonly PostStatus[] = ["draft", "scheduled"];

export function createInteractionService(deps: InteractionServiceDeps): InteractionService {
  const { store } = deps;
  const log = deps.logger.child({ component: "interactions" });
  const localeOf = (value: string): Locale =>
    deps.i18n.locales.find((locale) => locale === value) ?? deps.i18n.defaultLocale;

  /** Rows of another tenant are treated as absent. */
  const own = <T extends { tenantId: string }>(row: T | null, tenantId: string): T | null =>
    row && row.tenantId === tenantId ? row : null;

  const service: InteractionService = {
    async vote(tenantId, postId, telegramUserId, index) {
      const result = await store.inVoteTransaction(
        async (
          tx,
        ): Promise<Result<{ emoji: string; active: boolean }, "not_ready" | "expired">> => {
          const counters = own(await tx.lockCounters(postId), tenantId);
          if (!counters) return err("not_ready");
          const emoji = counters.emojis[index];
          if (emoji === undefined) return err("expired");
          const previous = await tx.findVote(postId, telegramUserId);
          const change = applyVote(
            previous !== null && previous < counters.emojis.length ? previous : null,
            index,
          );
          await tx.saveVote({ postId, tenantId, telegramUserId, emojiIndex: change.next });
          for (const { index: slot, delta } of change.deltas) {
            await tx.addToCounter(postId, slot, delta);
          }
          return ok({ emoji, active: change.next !== null });
        },
      );
      return result;
    },

    async reveal(tenantId, postId, telegramUserId) {
      const hidden = own(await store.findHidden(postId), tenantId);
      if (!hidden) return err("missing");
      await store.recordReveal({ postId, tenantId, telegramUserId });
      const short = hidden.content.text.length <= CALLBACK_ALERT_MAX;
      return ok({ text: hidden.content.text, entities: hidden.content.entities, short });
    },

    async answer(tenantId, postId, telegramUserId, index) {
      const quiz = own(await store.findQuiz(postId), tenantId);
      if (!quiz) return err("missing");
      if (index < 0 || index >= quiz.options.length) return err("expired");
      const stored = await store.answerQuiz({
        postId,
        tenantId,
        telegramUserId,
        optionIndex: index,
      });
      const correct = stored.chosen === quiz.correctIndex;
      return ok({
        first: stored.first,
        chosen: stored.chosen,
        chosenText: quiz.options[stored.chosen] ?? "",
        correct,
        correctText: quiz.options[quiz.correctIndex] ?? "",
        explanation: quiz.explanation,
      });
    },

    async stats(tenantId, postId) {
      const [counters, hidden, quiz] = await Promise.all([
        store.findCounters(postId),
        store.findHidden(postId),
        store.findQuiz(postId),
      ]);
      const stats: InteractionStats = {};
      const ownCounters = own(counters, tenantId);
      if (ownCounters) {
        stats.reactions = ownCounters.emojis.map((emoji, i) => ({
          emoji,
          count: ownCounters.counts[i] ?? 0,
        }));
      }
      const ownHidden = own(hidden, tenantId);
      if (ownHidden) {
        stats.hidden = {
          clicks: ownHidden.revealCount,
          users: await store.countRevealUsers(postId),
        };
      }
      const ownQuiz = own(quiz, tenantId);
      if (ownQuiz) {
        const byOption = await store.countQuizAnswers(postId);
        const perOption = ownQuiz.options.map((_, i) => byOption.get(i) ?? 0);
        stats.quiz = {
          total: perOption.reduce((sum, n) => sum + n, 0),
          correct: perOption[ownQuiz.correctIndex] ?? 0,
          perOption,
        };
      }
      return stats;
    },

    async keyboardMatches(tenantId, postId, chatId, messageId) {
      const keyboard = own(await store.findKeyboard(postId), tenantId);
      return keyboard?.chatId === chatId && keyboard.messageId === messageId;
    },

    async getSetup(tenantId, postId) {
      const [hidden, quiz] = await Promise.all([store.findHidden(postId), store.findQuiz(postId)]);
      const ownHidden = own(hidden, tenantId);
      const ownQuiz = own(quiz, tenantId);
      return {
        hidden: ownHidden ? { buttonText: ownHidden.buttonText } : null,
        quiz: ownQuiz
          ? {
              options: ownQuiz.options,
              correctIndex: ownQuiz.correctIndex,
              explanation: ownQuiz.explanation,
            }
          : null,
      };
    },

    async setHidden(tenantId, postId, buttonText, content) {
      const parsed = hiddenContentSchema.safeParse(content);
      if (!parsed.success || buttonText.trim() === "") return err("hidden_invalid");
      await store.upsertHidden({ postId, tenantId, buttonText, content: parsed.data });
      log.info({ tenantId, postId }, "hidden text saved");
      return ok(undefined);
    },

    async removeHidden(tenantId, postId) {
      if (!own(await store.findHidden(postId), tenantId)) return;
      await store.removeHidden(postId);
      log.info({ tenantId, postId }, "hidden text removed");
    },

    async setQuiz(tenantId, postId, quiz) {
      const valid =
        quiz.options.length >= 2 &&
        quiz.options.length <= 8 &&
        quiz.correctIndex >= 0 &&
        quiz.correctIndex < quiz.options.length;
      if (!valid) return err("quiz_invalid");
      await store.upsertQuiz({ postId, tenantId, ...quiz });
      log.info({ tenantId, postId, options: quiz.options.length }, "quiz saved");
      return ok(undefined);
    },

    async removeQuiz(tenantId, postId) {
      if (!own(await store.findQuiz(postId), tenantId)) return;
      await store.removeQuiz(postId);
      log.info({ tenantId, postId }, "quiz removed");
    },

    async extras(tenantId, postId) {
      const setup = await service.getSetup(tenantId, postId);
      return {
        ...(setup.hidden ? { hidden: { buttonText: setup.hidden.buttonText } } : {}),
        ...(setup.quiz ? { quiz: { options: setup.quiz.options } } : {}),
      };
    },

    async menuRows(input) {
      const t = (key: string) => deps.i18n.t(localeOf(input.locale), key);
      const hiddenRow = [
        { text: t("templates-hidden-menu"), callback_data: `ht|${input.postNumber}|m` },
      ];
      const quizRow = [
        { text: t("templates-quiz-menu"), callback_data: `qs|${input.postNumber}|m` },
      ];
      if (EDITABLE.includes(input.status)) return [hiddenRow, quizRow];
      if (input.status !== "published") return [];
      const setup = await service.getSetup(input.tenantId, input.postId);
      return [...(setup.hidden ? [hiddenRow] : []), ...(setup.quiz ? [quizRow] : [])];
    },

    async cardLines(input) {
      const locale = localeOf(input.locale);
      const t = (key: string, params?: Record<string, string | number>) =>
        deps.i18n.t(locale, key, params);
      const stats = await service.stats(input.tenantId, input.postId);
      const lines: string[] = [];
      if (stats.reactions && stats.reactions.length > 0) {
        const list = stats.reactions.map((r) => `${r.emoji} ${String(r.count)}`).join("  ");
        lines.push(t("templates-card-reactions", { list }));
      }
      if (stats.hidden) {
        lines.push(t("templates-card-hidden", stats.hidden));
      }
      if (stats.quiz) {
        const setup = await service.getSetup(input.tenantId, input.postId);
        const correctPercent =
          stats.quiz.total === 0 ? 0 : Math.round((stats.quiz.correct / stats.quiz.total) * 100);
        lines.push(t("templates-card-quiz", { total: stats.quiz.total, correctPercent }));
        setup.quiz?.options.forEach((option, i) => {
          lines.push(
            t("templates-card-quiz-option", {
              index: i + 1,
              option,
              count: stats.quiz?.perOption[i] ?? 0,
            }),
          );
        });
      }
      return lines;
    },
  };
  return service;
}
