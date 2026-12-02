import type { InlineKeyboardButton } from "grammy/types";

import type { DomainErrorParams, TenantContext } from "../../../shared/index.js";
import type { PostContentJson } from "../models/post-content-json.js";
import type { PostKind, PostStatus } from "../models/post-status.js";

export type PublishPhase = "schedule" | "publish";

/** The post as extension modules see it in gates, transformers and menu contributions. */
export interface PostView {
  readonly id: string;
  readonly number: number;
  readonly tenantId: string;
  readonly botId: string;
  readonly channelId: string | null;
  readonly kind: "regular" | "ad";
  readonly profile: "regular" | "ad";
  readonly status: PostStatus;
  readonly publishAt: Date | null;
  readonly publishedAt: Date | null;
  readonly messageIds: readonly number[];
  readonly content: PostContentJson;
  readonly noteId: string;
  readonly editorTelegramUserId: number;
}

export interface PublishGateInput {
  readonly post: PostView;
  readonly phase: PublishPhase;
}

export type PublishGateResult =
  | { readonly state: "ready" }
  | { readonly state: "wait"; readonly reasonCode: string }
  | {
      readonly state: "blocked";
      readonly code: string;
      readonly messageKey: string;
      readonly params?: DomainErrorParams;
    };

export interface PublishGate {
  readonly name: string;
  check(input: PublishGateInput): Promise<PublishGateResult>;
}

export interface PublishContentTransformer {
  readonly name: string;
  transform(input: {
    readonly post: PostView;
    readonly content: PostContentJson;
  }): Promise<PostContentJson>;
}

export type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string;

export interface PostMenuContribution {
  readonly id: string;
  readonly order: number;
  buttons(
    view: PostView,
    actor: TenantContext,
    t: Translate,
  ): Promise<readonly InlineKeyboardButton[][]>;
  cardLines?(view: PostView, actor: TenantContext, t: Translate): Promise<readonly string[]>;
}

/** Builds the public post view from rows already loaded inside the posts module. */
export function postViewOf(
  post: {
    readonly id: string;
    readonly number: number;
    readonly tenantId: string;
    readonly channelId: string | null;
    readonly kind: PostKind;
    readonly status: PostStatus;
    readonly publishAt: Date | null;
    readonly publishedAt: Date | null;
    readonly messageIds: readonly number[];
    readonly noteId: string;
    readonly editorTelegramUserId: number;
  },
  content: PostContentJson,
  botId: string,
): PostView {
  return {
    id: post.id,
    number: post.number,
    tenantId: post.tenantId,
    botId,
    channelId: post.channelId,
    kind: post.kind,
    profile: post.kind,
    status: post.status,
    publishAt: post.publishAt,
    publishedAt: post.publishedAt,
    messageIds: post.messageIds,
    content,
    noteId: post.noteId,
    editorTelegramUserId: post.editorTelegramUserId,
  };
}

/** What analytics and audience modules learn right after a post reached the channel. */
export interface PostPublishedEvent {
  readonly tenantId: string;
  readonly botId: string;
  readonly postId: string;
  readonly postNumber: number;
  readonly channelId: string;
  readonly kind: "regular" | "ad";
  readonly publishedAt: Date;
  readonly messageIds: readonly number[];
}

export type PostPublishedListener = (event: PostPublishedEvent) => Promise<void>;

export interface PublishHooks {
  registerPublishGate(gate: PublishGate): void;
  registerContentTransformer(transformer: PublishContentTransformer): void;
  registerPostMenuContribution(contribution: PostMenuContribution): void;
  /** Post-publish observers (stats, audience); each runs isolated after the publish transaction. */
  registerPublishedListener(listener: PostPublishedListener): void;
  publishedListeners(): readonly PostPublishedListener[];
  /** Gates run in registration order; the first blocked result beats every wait. */
  runGates(input: PublishGateInput): Promise<PublishGateResult>;
  applyContentTransformers(input: {
    readonly post: PostView;
    readonly content: PostContentJson;
  }): Promise<PostContentJson>;
  menuContributions(): readonly PostMenuContribution[];
}

/** Mutable registry owned by the posts module; apps register other modules at startup. */
export function createPublishHooks(): PublishHooks {
  const gates: PublishGate[] = [];
  const transformers: PublishContentTransformer[] = [];
  const contributions: PostMenuContribution[] = [];
  const listeners: PostPublishedListener[] = [];
  return {
    registerPublishGate(gate) {
      gates.push(gate);
    },
    registerContentTransformer(transformer) {
      transformers.push(transformer);
    },
    registerPostMenuContribution(contribution) {
      contributions.push(contribution);
    },
    registerPublishedListener(listener) {
      listeners.push(listener);
    },
    publishedListeners() {
      return [...listeners];
    },
    async runGates(input) {
      let waiting: Extract<PublishGateResult, { state: "wait" }> | null = null;
      for (const gate of gates) {
        const result = await gate.check(input);
        if (result.state === "blocked") return result;
        if (result.state === "wait" && waiting === null) waiting = result;
      }
      return waiting ?? { state: "ready" };
    },
    async applyContentTransformers(input) {
      let content = input.content;
      for (const transformer of transformers) {
        content = await transformer.transform({ post: input.post, content });
      }
      return content;
    },
    menuContributions() {
      return [...contributions].sort((a, b) => a.order - b.order);
    },
  };
}
