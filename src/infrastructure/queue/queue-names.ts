/** BullMQ queue names (kebab-case). Feature milestones add their queues here. */
export const QUEUE_NAMES = {
  system: "system",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
