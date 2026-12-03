import { describe, expect, it } from "vitest";

import { createPublishHooks, type PostView } from "./publish-hooks.js";

const post: PostView = {
  id: "post",
  number: 1,
  tenantId: "tenant",
  botId: "bot",
  channelId: "channel",
  kind: "regular",
  profile: "regular",
  status: "draft",
  publishAt: null,
  publishedAt: null,
  messageIds: [],
  content: {
    version: 1,
    text: "hello",
    entities: [],
    buttons: [],
    media: [],
    linkPreview: null,
    showCaptionAboveMedia: false,
    meta: { sourceMessageIds: [], mediaGroupId: null },
  },
  noteId: "note",
  editorTelegramUserId: 1,
};

describe("publish hooks", () => {
  it("runs gates in registration order", async () => {
    const calls: string[] = [];
    const hooks = createPublishHooks();
    for (const name of ["first", "second"]) {
      hooks.registerPublishGate({
        name,
        check: async () => {
          calls.push(name);
          return { state: "ready" };
        },
      });
    }
    await hooks.runGates({ post, phase: "publish" });
    expect(calls).toEqual(["first", "second"]);
  });

  it("returns blocked even when an earlier gate waits", async () => {
    const hooks = createPublishHooks();
    hooks.registerPublishGate({
      name: "waiting",
      check: async () => ({ state: "wait", reasonCode: "wait" }),
    });
    hooks.registerPublishGate({
      name: "blocked",
      check: async () => ({ state: "blocked", code: "bad", messageKey: "bad" }),
    });
    const result = await hooks.runGates({ post, phase: "publish" });
    expect(result).toEqual({ state: "blocked", code: "bad", messageKey: "bad" });
  });

  it("keeps the first wait when no gate blocks", async () => {
    const hooks = createPublishHooks();
    for (const reasonCode of ["one", "two"]) {
      hooks.registerPublishGate({
        name: reasonCode,
        check: async () => ({ state: "wait", reasonCode }),
      });
    }
    expect(await hooks.runGates({ post, phase: "publish" })).toEqual({
      state: "wait",
      reasonCode: "one",
    });
  });

  it("applies transformers in registration order", async () => {
    const hooks = createPublishHooks();
    hooks.registerContentTransformer({
      name: "a",
      transform: async ({ content }) => ({ ...content, text: `${content.text}a` }),
    });
    hooks.registerContentTransformer({
      name: "b",
      transform: async ({ content }) => ({ ...content, text: `${content.text}b` }),
    });
    const result = await hooks.applyContentTransformers({ post, content: post.content });
    expect(result.text).toBe("helloab");
  });
});
