/** BullMQ queue names (kebab-case). */
export const QUEUE_NAMES = {
  system: "system",
  webhook: "webhook",
  publish: "publish",
  postLifecycle: "post-lifecycle",
  media: "media",
  stats: "stats",
  audience: "audience",
  integrations: "integrations",
  notifications: "notifications",
  maintenance: "maintenance",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
