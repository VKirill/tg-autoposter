import { beforeAll, describe, expect, it, vi } from "vitest";

import { createI18n, LOCALES_DIR, type I18n } from "../../../infrastructure/i18n/index.js";
import { createLogger } from "../../../infrastructure/logger/index.js";
import { ok } from "../../../shared/index.js";
import type { EditablePost, PostContentJson } from "../../posts/index.js";
import { disabledAiShortener, type AiShortener } from "../index.js";
import { createLongFormatService } from "./long-format-service.js";

const logger = createLogger({ level: "silent", version: "test" });
let i18n: I18n;

beforeAll(async () => {
  i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "en", logger });
});

function content(media: PostContentJson["media"]): PostContentJson {
  return {
    version: 1,
    text: "x".repeat(1100),
    entities: [],
    media,
    linkPreview: null,
    buttons: [],
    showCaptionAboveMedia: false,
    meta: { sourceMessageIds: [1], mediaGroupId: null },
  };
}

function photo(): PostContentJson["media"] {
  return [{ type: "photo", fileId: "f", fileUniqueId: "u" }];
}

function service(overrides: {
  publicBaseUrl?: string;
  rich?: boolean;
  ai?: AiShortener;
  content?: PostContentJson;
}) {
  const editable: EditablePost = {
    postId: "post-1",
    postNumber: 7,
    channelId: "channel-1",
    kind: "regular",
    status: "draft",
    content: overrides.content ?? content(photo()),
  };
  const mediaAdds: unknown[] = [];
  const integrationAdds: unknown[] = [];
  const queueOf = (store: unknown[]) => ({
    add: (...args: unknown[]) => {
      store.push(args);
      return Promise.resolve({});
    },
    getJob: () => Promise.resolve(null),
  });
  const posts = {
    findPostByNumber: () =>
      Promise.resolve({
        id: "post-1",
        channelId: "channel-1",
        kind: "regular" as const,
        status: "draft" as const,
        messageIds: [],
        editorTelegramUserId: 1,
        noteId: "note-1",
        chatId: -100,
        longFormat: "none" as const,
      }),
    getPostContent: () => Promise.resolve(overrides.content ?? content(photo())),
    getPostForEdit: () => Promise.resolve(ok(editable)),
    refreshPreview: vi.fn(() => Promise.resolve()),
    startContentEdit: vi.fn(() => Promise.resolve(ok(undefined))),
    setLongFormat: vi.fn(() => Promise.resolve(ok(undefined))),
  };
  const longFormats = createLongFormatService({
    posts: posts as never,
    mediaQueue: queueOf(mediaAdds) as never,
    integrationsQueue: queueOf(integrationAdds) as never,
    publicBaseUrl: overrides.publicBaseUrl,
    richMessagesEnabled: overrides.rich ?? false,
    aiShortener: overrides.ai ?? disabledAiShortener,
    i18n,
    logger,
    captionLimit: () => Promise.resolve(1000),
  });
  return { longFormats, posts, mediaAdds, integrationAdds };
}

describe("long-format availability matrix", () => {
  const enabledAi: AiShortener = { enabled: true, shorten: disabledAiShortener.shorten };

  it("enables link preview only with a public URL and one photo", () => {
    expect(
      service({ publicBaseUrl: "https://example.test" }).longFormats.availableFormats(
        { longFormat: "none" },
        content(photo()),
      ),
    ).toEqual([
      { format: "link_preview", enabled: true },
      { format: "edit", enabled: true },
    ]);
    expect(
      service({}).longFormats.availableFormats({ longFormat: "none" }, content(photo()))[0],
    ).toEqual({
      format: "link_preview",
      enabled: false,
      reasonKey: "templates-long-preview-needs-url",
    });
    expect(
      service({ publicBaseUrl: "https://example.test" }).longFormats.availableFormats(
        { longFormat: "none" },
        content([{ type: "video", fileId: "v", fileUniqueId: "vu" }]),
      )[0],
    ).toEqual({
      format: "link_preview",
      enabled: false,
      reasonKey: "templates-long-preview-needs-photo",
    });
  });

  it("hides rich and AI behind their feature availability", () => {
    expect(
      service({ publicBaseUrl: "https://example.test", rich: true, ai: enabledAi })
        .longFormats.availableFormats({ longFormat: "none" }, content(photo()))
        .map((item) => item.format),
    ).toEqual(["link_preview", "rich", "edit", "ai"]);
    expect(
      service({ publicBaseUrl: "https://example.test" })
        .longFormats.availableFormats({ longFormat: "none" }, content(photo()))
        .map((item) => item.format),
    ).toEqual(["link_preview", "edit"]);
  });
});

describe("issueActions", () => {
  it("returns one button per available format", async () => {
    const { longFormats } = service({ publicBaseUrl: "https://example.test" });
    const rows = await longFormats.issueActions({
      tenantId: "tenant-1",
      postId: "post-1",
      postNumber: 7,
      issues: [
        { code: "caption_too_long", severity: "error", params: { length: 1100, limit: 1024 } },
      ],
      locale: "en",
    });
    expect(
      rows.map((row) =>
        row.map((button) => [button.text, "callback_data" in button ? button.callback_data : ""]),
      ),
    ).toEqual([[["🖼 Image above the text", "lf|7|lp"]], [["✏️ Shorten manually", "lf|7|ed"]]]);
  });

  it("encodes disabled formats as alert actions", async () => {
    const { longFormats } = service({});
    const rows = await longFormats.issueActions({
      tenantId: "tenant-1",
      postId: "post-1",
      postNumber: 7,
      issues: [
        { code: "caption_too_long", severity: "error", params: { length: 1100, limit: 1024 } },
      ],
      locale: "en",
    });
    expect(
      rows[0]?.[0] && "callback_data" in rows[0][0] ? rows[0][0].callback_data : undefined,
    ).toBe("lf|7|x.link_preview");
  });
});
