import type {
  CountersView,
  HiddenView,
  InteractionStore,
  KeyboardView,
  QuizView,
  VoteTx,
} from "./interaction-store.js";

/** In-memory `InteractionStore` for unit tests; votes run one at a time like row locks. */
export function createMemoryInteractionStore() {
  const counters = new Map<string, { tenantId: string; emojis: string[]; counts: number[] }>();
  const votes = new Map<string, number>();
  const hidden = new Map<string, HiddenView>();
  const keyboards = new Map<string, KeyboardView>();
  const reveals = new Set<string>();
  const quizzes = new Map<string, QuizView>();
  const answers = new Map<string, number>();
  let lock: Promise<unknown> = Promise.resolve();
  const key = (postId: string, userId: number) => `${postId}:${String(userId)}`;

  const tx: VoteTx = {
    lockCounters(postId) {
      const row = counters.get(postId);
      return Promise.resolve(row ? ({ ...row } as CountersView) : null);
    },
    findVote: (postId, userId) => Promise.resolve(votes.get(key(postId, userId)) ?? null),
    saveVote(input) {
      const k = key(input.postId, input.telegramUserId);
      if (input.emojiIndex === null) votes.delete(k);
      else votes.set(k, input.emojiIndex);
      return Promise.resolve();
    },
    addToCounter(postId, index, delta) {
      const row = counters.get(postId);
      if (row) row.counts[index] = Math.max(0, (row.counts[index] ?? 0) + delta);
      return Promise.resolve();
    },
  };

  const store: InteractionStore = {
    inVoteTransaction<T>(fn: (t: VoteTx) => Promise<T>): Promise<T> {
      const run = lock.then(() => fn(tx));
      lock = run.catch(() => undefined);
      return run;
    },
    findCounters(postId) {
      const row = counters.get(postId);
      return Promise.resolve(row ? { ...row, counts: [...row.counts] } : null);
    },
    findKeyboard: (postId) => Promise.resolve(keyboards.get(postId) ?? null),
    findHidden: (postId) => Promise.resolve(hidden.get(postId) ?? null),
    upsertHidden(input) {
      const revealCount = hidden.get(input.postId)?.revealCount ?? 0;
      hidden.set(input.postId, {
        tenantId: input.tenantId,
        buttonText: input.buttonText,
        content: input.content,
        revealCount,
      });
      return Promise.resolve();
    },
    removeHidden(postId) {
      hidden.delete(postId);
      return Promise.resolve();
    },
    recordReveal(input) {
      reveals.add(key(input.postId, input.telegramUserId));
      const row = hidden.get(input.postId);
      if (row) hidden.set(input.postId, { ...row, revealCount: row.revealCount + 1 });
      return Promise.resolve();
    },
    countRevealUsers: (postId) =>
      Promise.resolve([...reveals].filter((k) => k.startsWith(`${postId}:`)).length),
    findQuiz: (postId) => Promise.resolve(quizzes.get(postId) ?? null),
    upsertQuiz(input) {
      quizzes.set(input.postId, {
        tenantId: input.tenantId,
        options: [...input.options],
        correctIndex: input.correctIndex,
        explanation: input.explanation,
      });
      return Promise.resolve();
    },
    removeQuiz(postId) {
      quizzes.delete(postId);
      for (const k of [...answers.keys()]) if (k.startsWith(`${postId}:`)) answers.delete(k);
      return Promise.resolve();
    },
    answerQuiz(input) {
      const k = key(input.postId, input.telegramUserId);
      const existing = answers.get(k);
      if (existing !== undefined) return Promise.resolve({ first: false, chosen: existing });
      answers.set(k, input.optionIndex);
      return Promise.resolve({ first: true, chosen: input.optionIndex });
    },
    countQuizAnswers(postId) {
      const result = new Map<number, number>();
      for (const [k, option] of answers) {
        if (k.startsWith(`${postId}:`)) result.set(option, (result.get(option) ?? 0) + 1);
      }
      return Promise.resolve(result);
    },
  };

  return {
    store,
    /** Counters as `afterPublish` creates them. */
    /** The published keyboard row a public callback must match. */
    initKeyboard(postId: string, tenantId: string, chatId: number, messageId: number) {
      keyboards.set(postId, { tenantId, chatId, messageId });
    },
    initCounters(postId: string, tenantId: string, emojis: readonly string[]) {
      counters.set(postId, { tenantId, emojis: [...emojis], counts: emojis.map(() => 0) });
    },
    counts: (postId: string) => counters.get(postId)?.counts ?? [],
  };
}
