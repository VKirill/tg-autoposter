import { describe, expect, it } from "vitest";

import { POST_STATUSES, canTransition, type PostStatus } from "./post-status.js";

const ALLOWED: Record<PostStatus, PostStatus[]> = {
  draft: ["scheduled"],
  scheduled: ["scheduled", "publishing", "cancelled", "failed"],
  publishing: ["published", "failed", "unknown", "scheduled"],
  published: ["deleted"],
  failed: ["scheduled"],
  cancelled: ["scheduled"],
  deleted: [],
  unknown: ["published", "scheduled"],
};

const cases = POST_STATUSES.flatMap((from) =>
  POST_STATUSES.map((to) => [from, to, ALLOWED[from].includes(to)] as const),
);

describe("canTransition", () => {
  it("covers all 64 pairs", () => {
    expect(cases).toHaveLength(64);
  });

  it.each(cases)("%s → %s: %s", (from, to, allowed) => {
    expect(canTransition(from, to)).toBe(allowed);
  });
});
