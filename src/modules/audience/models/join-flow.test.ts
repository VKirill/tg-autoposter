import { describe, expect, it } from "vitest";

import { encodeCallbackData } from "../../../shared/index.js";
import {
  APPROVE_AFTER_WELCOME_MS,
  isWithinWelcomeWindow,
  planJoinActions,
  type JoinPlan,
  type JoinPlanInput,
} from "./join-flow.js";

const base = {
  autoApprove: false,
  approveDelaySeconds: 0,
  welcomeEnabled: false,
  welcomes: [],
} as const;

describe("planJoinActions", () => {
  const cases: readonly { name: string; input: JoinPlanInput; expected: JoinPlan }[] = [
    {
      name: "auto-approve off and welcomes off produce no actions",
      input: base,
      expected: { inlineWelcomePosition: null, welcomeJobs: [], approve: { mode: "none" } },
    },
    {
      name: "welcomes off and zero approve delay approve inline",
      input: { ...base, autoApprove: true },
      expected: { inlineWelcomePosition: null, welcomeJobs: [], approve: { mode: "inline" } },
    },
    {
      name: "two welcomes delay approval five seconds after the last one",
      input: {
        autoApprove: true,
        approveDelaySeconds: 0,
        welcomeEnabled: true,
        welcomes: [
          { position: 1, delaySeconds: 0 },
          { position: 2, delaySeconds: 30 },
        ],
      },
      expected: {
        inlineWelcomePosition: 1,
        welcomeJobs: [{ position: 2, delayMs: 30_000 }],
        approve: { mode: "delayed", delayMs: 30_000 + APPROVE_AFTER_WELCOME_MS },
      },
    },
    {
      name: "zero-delay welcomes are spaced apart",
      input: {
        ...base,
        welcomeEnabled: true,
        welcomes: [
          { position: 1, delaySeconds: 0 },
          { position: 2, delaySeconds: 0 },
          { position: 3, delaySeconds: 0 },
        ],
      },
      expected: {
        inlineWelcomePosition: 1,
        welcomeJobs: [
          { position: 2, delayMs: 1_100 },
          { position: 3, delayMs: 2_200 },
        ],
        approve: { mode: "none" },
      },
    },
    {
      name: "a long approve delay wins over the welcome tail",
      input: {
        autoApprove: true,
        approveDelaySeconds: 3_600,
        welcomeEnabled: true,
        welcomes: [
          { position: 1, delaySeconds: 0 },
          { position: 2, delaySeconds: 30 },
        ],
      },
      expected: {
        inlineWelcomePosition: 1,
        welcomeJobs: [{ position: 2, delayMs: 30_000 }],
        approve: { mode: "delayed", delayMs: 3_600_000 },
      },
    },
    {
      name: "a nonzero first welcome is a job too",
      input: {
        ...base,
        welcomeEnabled: true,
        welcomes: [
          { position: 2, delaySeconds: 60 },
          { position: 1, delaySeconds: 10 },
        ],
      },
      expected: {
        inlineWelcomePosition: null,
        welcomeJobs: [
          { position: 1, delayMs: 10_000 },
          { position: 2, delayMs: 60_000 },
        ],
        approve: { mode: "none" },
      },
    },
  ];

  for (const { name, input, expected } of cases) {
    it(name, () => {
      expect(planJoinActions(input)).toEqual(expected);
    });
  }
});

describe("isWithinWelcomeWindow", () => {
  const requestedAt = new Date("2026-01-01T12:00:00Z");

  it("is true at 289 seconds and false at 291 seconds", () => {
    expect(isWithinWelcomeWindow(requestedAt, new Date(requestedAt.getTime() + 289_000))).toBe(
      true,
    );
    expect(isWithinWelcomeWindow(requestedAt, new Date(requestedAt.getTime() + 291_000))).toBe(
      false,
    );
  });
});

describe("audience callback data", () => {
  it("fits every documented callback into 64 bytes", () => {
    const args = [
      "o",
      "aa",
      "ad.86400",
      "we",
      "sb",
      "wl",
      "wa",
      "wv.5",
      "wt.5.86400",
      "wd.5",
      "wD.5",
    ];
    for (const arg of args) {
      const data = encodeCallbackData("au", 99_999, arg);
      expect(Buffer.byteLength(data, "utf8")).toBeLessThanOrEqual(64);
    }
    expect(Buffer.byteLength(encodeCallbackData("au", 0, "cx"), "utf8")).toBeLessThanOrEqual(64);
  });
});
