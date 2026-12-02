import type { Database } from "../../../infrastructure/db/index.js";
import type { HiddenContentValue } from "../models/template-values.js";
import { hiddenTextRepository } from "./hidden-text-repository.js";
import { postKeyboardRepository } from "./post-keyboard-repository.js";
import { quizRepository } from "./quiz-repository.js";
import { reactionRepository } from "./reaction-repository.js";

export interface CountersView {
  readonly tenantId: string;
  readonly emojis: readonly string[];
  readonly counts: readonly number[];
}

export interface KeyboardView {
  readonly tenantId: string;
  readonly chatId: number;
  readonly messageId: number;
}

export interface HiddenView {
  readonly tenantId: string;
  readonly buttonText: string;
  readonly content: HiddenContentValue;
  readonly revealCount: number;
}

export interface QuizView {
  readonly tenantId: string;
  readonly options: readonly string[];
  readonly correctIndex: number;
  readonly explanation: string | null;
}

/** Operations of one vote; the counters row stays locked until the callback returns. */
export interface VoteTx {
  lockCounters(postId: string): Promise<CountersView | null>;
  findVote(postId: string, telegramUserId: number): Promise<number | null>;
  saveVote(input: {
    postId: string;
    tenantId: string;
    telegramUserId: number;
    emojiIndex: number | null;
  }): Promise<void>;
  addToCounter(postId: string, index: number, delta: 1 | -1): Promise<void>;
}

/** What the interaction service stores; an in-memory version backs its unit tests. */
export interface InteractionStore {
  inVoteTransaction<T>(fn: (tx: VoteTx) => Promise<T>): Promise<T>;
  findCounters(postId: string): Promise<CountersView | null>;
  findKeyboard(postId: string): Promise<KeyboardView | null>;
  findHidden(postId: string): Promise<HiddenView | null>;
  upsertHidden(input: {
    postId: string;
    tenantId: string;
    buttonText: string;
    content: HiddenContentValue;
  }): Promise<void>;
  removeHidden(postId: string): Promise<void>;
  recordReveal(input: { postId: string; tenantId: string; telegramUserId: number }): Promise<void>;
  countRevealUsers(postId: string): Promise<number>;
  findQuiz(postId: string): Promise<QuizView | null>;
  upsertQuiz(input: {
    postId: string;
    tenantId: string;
    options: readonly string[];
    correctIndex: number;
    explanation: string | null;
  }): Promise<void>;
  removeQuiz(postId: string): Promise<void>;
  answerQuiz(input: {
    postId: string;
    tenantId: string;
    telegramUserId: number;
    optionIndex: number;
  }): Promise<{ first: boolean; chosen: number }>;
  countQuizAnswers(postId: string): Promise<Map<number, number>>;
}

export function createInteractionStore(db: Database): InteractionStore {
  return {
    inVoteTransaction: (fn) =>
      db.transaction((tx) =>
        fn({
          lockCounters: (postId) => reactionRepository.lockCounters(tx, postId),
          findVote: (postId, userId) => reactionRepository.findVote(tx, postId, userId),
          saveVote: (input) => reactionRepository.saveVote(tx, input),
          addToCounter: (postId, index, delta) =>
            reactionRepository.addToCounter(tx, postId, index, delta),
        }),
      ),
    findCounters: (postId) => reactionRepository.findCounters(db, postId),
    findKeyboard: (postId) => postKeyboardRepository.find(db, postId),
    findHidden: (postId) => hiddenTextRepository.find(db, postId),
    upsertHidden: (input) => hiddenTextRepository.upsert(db, input),
    removeHidden: (postId) => hiddenTextRepository.remove(db, postId),
    recordReveal: (input) => hiddenTextRepository.recordReveal(db, input),
    countRevealUsers: (postId) => hiddenTextRepository.countUsers(db, postId),
    findQuiz: (postId) => quizRepository.find(db, postId),
    upsertQuiz: (input) => quizRepository.upsert(db, input),
    removeQuiz: (postId) => db.transaction((tx) => quizRepository.remove(tx, postId)),
    answerQuiz: (input) => quizRepository.answer(db, input),
    countQuizAnswers: (postId) => quizRepository.countByOption(db, postId),
  };
}
