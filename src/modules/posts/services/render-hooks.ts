import type { InlineKeyboardButton } from "grammy/types";

import { ok, type Result } from "../../../shared/index.js";
import type { PostContentJson } from "../models/post-content-json.js";
import type { ContentIssue } from "../models/post-content.js";
import type { PostOptions } from "../models/post-options.js";
import type { PostKind, PostStatus } from "../models/post-status.js";

/**
 * Rendering port. Posts call it; the templates module implements it and
 * registers itself through `registerRenderHooks`, so posts never import templates.
 */
export interface PostRenderInput {
  readonly tenantId: string;
  readonly botId: string;
  readonly channelId: string | null;
  readonly postId: string;
  readonly postNumber: number;
  readonly kind: PostKind;
  readonly content: PostContentJson;
  readonly options: PostOptions;
  readonly purpose: "preview" | "publish";
  readonly skipPostExtras?: boolean;
}

export type RenderWarning = "album_buttons_dropped" | "rich_media_dropped" | "rich_buttons_dropped";

export interface RenderedPost {
  readonly content: PostContentJson;
  readonly keyboard: InlineKeyboardButton[][];
  readonly warnings: readonly RenderWarning[];
}

export interface AfterPublishInput {
  readonly tenantId: string;
  readonly botId: string;
  readonly channelId: string;
  readonly postId: string;
  readonly postNumber: number;
  readonly kind: PostKind;
  readonly chatId: number;
  readonly messageIds: readonly number[];
  /** Final URL rows after publish transformers (click tracking), in keyboard order. */
  readonly urlButtons?: PostContentJson["buttons"];
}

export interface PostRenderHooks {
  render(input: PostRenderInput): Promise<Result<RenderedPost, ContentIssue[]>>;
  afterPublish(input: AfterPublishInput): Promise<void>;
  defaultOptions(input: {
    tenantId: string;
    channelId: string;
    profile: PostKind;
  }): Promise<Partial<PostOptions>>;
  menuRows(input: {
    tenantId: string;
    postId: string;
    postNumber: number;
    status: PostStatus;
    locale: string;
  }): Promise<InlineKeyboardButton[][]>;
  cardLines(input: { tenantId: string; postId: string; locale: string }): Promise<string[]>;
  issueActions(input: {
    tenantId: string;
    postId: string;
    postNumber: number;
    issues: readonly ContentIssue[];
    locale: string;
    longFormat?: PostOptions["longFormat"];
  }): Promise<InlineKeyboardButton[][]>;
}

/** Content unchanged, its own URL buttons as the keyboard, no extra rows. */
export const identityRenderHooks: PostRenderHooks = {
  render: (input) =>
    Promise.resolve(
      ok({
        content: input.content,
        keyboard: input.content.buttons.map((row) =>
          row.map((button) => ({ text: button.text, url: button.url })),
        ),
        warnings: [],
      }),
    ),
  afterPublish: () => Promise.resolve(),
  defaultOptions: () => Promise.resolve({}),
  menuRows: () => Promise.resolve([]),
  cardLines: () => Promise.resolve([]),
  issueActions: () => Promise.resolve([]),
};

/** The hooks currently registered; services read `current` on every call. */
export interface RenderHooksRef {
  current: PostRenderHooks;
}

export function createRenderHooksRef(): RenderHooksRef {
  return { current: identityRenderHooks };
}

/** Render input for a stored post. */
export function renderInputFor(
  post: {
    readonly id: string;
    readonly tenantId: string;
    readonly channelId: string | null;
    readonly number: number;
    readonly kind: PostKind;
    readonly options: PostOptions;
  },
  botId: string,
  content: PostContentJson,
  purpose: PostRenderInput["purpose"],
): PostRenderInput {
  return {
    tenantId: post.tenantId,
    botId,
    channelId: post.channelId,
    postId: post.id,
    postNumber: post.number,
    kind: post.kind,
    content,
    options: post.options,
    purpose,
  };
}
