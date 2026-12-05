import { and, eq, sql } from "drizzle-orm";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { DAY_MS, type Clock, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi, ChannelView, TenantDirectory } from "../../channels/index.js";
import type { PostContentJson } from "../models/post-content-json.js";
import type { NoteKind, PostKind, PostStatus } from "../models/post-status.js";
import { noteRepository } from "../repositories/note-repository.js";
import { postEventRepository } from "../repositories/post-event-repository.js";
import { postRepository } from "../repositories/post-repository.js";
import { notes, type NoteRow, type PostEventRow, type PostRow } from "../schema.js";

export const PLAN_DAYS = 14;
export const PAGE_SIZE = 10;

/** A post as other modules see it (no content). */
export interface PostSummary {
  readonly id: string;
  readonly number: number;
  readonly channelId: string | null;
  readonly kind: PostKind;
  readonly status: PostStatus;
  readonly publishAt: Date | null;
  readonly publishedAt: Date | null;
  readonly messageIds: number[];
  readonly editorTelegramUserId: number;
  readonly noteId: string | null;
  readonly noteTitle: string | null;
}

/** A publication entry exposed to calendar feeds and spreadsheet sync. */
export interface FeedPost {
  readonly postId: string;
  readonly channelId: string;
  readonly kind: "regular" | "ad";
  readonly status: "scheduled" | "publishing" | "published";
  readonly at: Date;
  readonly title: string | null;
  readonly messageLink: string | null;
}

export interface PlanItem {
  readonly post: PostRow;
  readonly note: NoteRow | null;
}

export interface PlanPage {
  readonly channel: ChannelView;
  readonly items: readonly PlanItem[];
  readonly total: number;
  readonly page: number;
  readonly pages: number;
}

export interface PostCard {
  readonly post: PostRow;
  readonly note: NoteRow | null;
  readonly channel: ChannelView | null;
  readonly editor: string;
  readonly events: readonly PostEventRow[];
  /** Number of the recurring parent, for "Repeat of post /postN". */
  readonly parentNumber: number | null;
}

export interface NoteListPage {
  readonly items: readonly { note: NoteRow; usedBy: number }[];
  readonly total: number;
  readonly page: number;
  readonly pages: number;
}

export interface DayOccupancy {
  readonly count: number;
  readonly times: readonly Date[];
}

export interface PostQueryService {
  listPlan(tenant: TenantContext, channelNo: number, page: number): Promise<PlanPage | null>;
  dayOccupancy(
    tenant: TenantContext,
    channelId: string,
    from: Date,
    to: Date,
    excludePostId?: string,
  ): Promise<DayOccupancy>;
  getCard(tenant: TenantContext, postNumber: number): Promise<PostCard | null>;
  listNotes(tenant: TenantContext, kind: NoteKind | "all", page: number): Promise<NoteListPage>;
  getNoteCard(
    tenant: TenantContext,
    noteNumber: number,
  ): Promise<{ note: NoteRow; usedBy: number } | null>;
  getPostSummary(tenantId: string, postId: string): Promise<PostSummary | null>;
  listPostsInRange(
    tenantId: string,
    query: { channelIds?: string[]; from: Date; to: Date; statuses: PostStatus[] },
  ): Promise<PostSummary[]>;
  /** Publications of channels in a time window, shaped for external schedule exports. */
  listScheduleForFeed(
    tenantId: string,
    channelIds: readonly string[],
    from: Date,
    to: Date,
  ): Promise<FeedPost[]>;
  getPostContent(tenantId: string, postId: string): Promise<PostContentJson | null>;
  /** Plain texts of the newest published posts of one channel, for style examples. */
  listRecentPublishedTexts(tenantId: string, channelId: string, limit: number): Promise<string[]>;
  /** Original message ids already imported from one external chat, for duplicate-free re-imports. */
  findImportedOriginalIds(
    tenantId: string,
    importSource: "notion" | "telegram-archive",
    originalChatId: number,
  ): Promise<Set<number>>;
  /** May this user see the post (tenant admins: all; members: their channels and own drafts). */
  canView(tenant: TenantContext, post: PostRow): Promise<boolean>;
}

export interface PostQueryDeps {
  readonly db: Database;
  readonly channels: ChannelsApi;
  readonly directory: TenantDirectory;
  readonly logger: Logger;
  readonly clock: Clock;
}

function toSummary(post: PostRow, noteTitle: string | null): PostSummary {
  return {
    id: post.id,
    number: post.number,
    channelId: post.channelId,
    kind: post.kind,
    status: post.status,
    publishAt: post.publishAt,
    publishedAt: post.publishedAt,
    messageIds: post.messageIds,
    editorTelegramUserId: post.editorTelegramUserId,
    noteId: post.noteId,
    noteTitle,
  };
}

const pagesOf = (total: number) => Math.max(1, Math.ceil(total / PAGE_SIZE));
const clampPage = (page: number, pages: number) => Math.min(Math.max(page, 0), pages - 1);

/** Read side of posts: content plan, cards, notes library, summaries for other modules. */
export function createPostQueryService(deps: PostQueryDeps): PostQueryService {
  const { db, channels } = deps;
  const log = deps.logger.child({ component: "post-query" });

  async function displayName(telegramUserId: number): Promise<string> {
    const user = await deps.directory.describeUser(telegramUserId);
    if (user?.username) return `@${user.username}`;
    return user?.firstName ?? String(telegramUserId);
  }

  const service: PostQueryService = {
    async canView(tenant, post) {
      if (tenant.role === "owner" || tenant.role === "admin") return true;
      if (!post.channelId) return post.editorTelegramUserId === tenant.actorTelegramId;
      return (await channels.getEffectiveRole(tenant, post.channelId)) !== null;
    },

    async dayOccupancy(tenant, channelId, from, to, excludePostId) {
      const channel = await channels.getChannel(tenant, channelId);
      if (!channel) return { count: 0, times: [] };
      if (!(tenant.role === "owner" || tenant.role === "admin")) {
        if ((await channels.getEffectiveRole(tenant, channel.id)) === null) {
          return { count: 0, times: [] };
        }
      }
      const times = await postRepository.listDayPublishTimes(
        db,
        tenant.tenantId,
        channel.id,
        from,
        to,
        excludePostId,
      );
      log.debug(
        {
          tenantId: tenant.tenantId,
          botId: tenant.botId,
          channelId: channel.id,
          from: from.toISOString(),
          to: to.toISOString(),
          count: times.length,
        },
        "picker day occupancy",
      );
      return { count: times.length, times };
    },

    async listPlan(tenant, channelNo, page) {
      const channel = await channels.getChannelByNumber(tenant, channelNo);
      if (!channel) return null;
      if (!(tenant.role === "owner" || tenant.role === "admin")) {
        if ((await channels.getEffectiveRole(tenant, channel.id)) === null) return null;
      }
      const from = deps.clock.now();
      const to = new Date(from.getTime() + PLAN_DAYS * DAY_MS);
      const total = await postRepository.countScheduledForChannel(
        db,
        tenant.tenantId,
        channel.id,
        from,
        to,
      );
      const pages = pagesOf(total);
      const current = clampPage(page, pages);
      const rows = await postRepository.listScheduledForChannel(
        db,
        tenant.tenantId,
        channel.id,
        from,
        to,
        { offset: current * PAGE_SIZE, limit: PAGE_SIZE },
      );
      const notes = await noteRepository.findNotesByIds(
        db,
        tenant.tenantId,
        rows.flatMap((row) => (row.noteId ? [row.noteId] : [])),
      );
      const byId = new Map(notes.map((note) => [note.id, note]));
      log.debug({ channelId: channel.id, page: current, total }, "plan rendered");
      return {
        channel,
        items: rows.map((post) => ({
          post,
          note: post.noteId ? (byId.get(post.noteId) ?? null) : null,
        })),
        total,
        page: current,
        pages,
      };
    },

    async getCard(tenant, postNumber) {
      const post = await postRepository.findPostByNumber(db, tenant.tenantId, postNumber);
      if (!post || !(await service.canView(tenant, post))) return null;
      const [note, channel, editor, events, parent] = await Promise.all([
        post.noteId ? noteRepository.findNoteById(db, tenant.tenantId, post.noteId) : null,
        post.channelId ? channels.getChannel(tenant, post.channelId) : null,
        displayName(post.editorTelegramUserId),
        postEventRepository.listEvents(db, tenant.tenantId, post.id),
        post.parentPostId
          ? postRepository.findPostById(db, tenant.tenantId, post.parentPostId)
          : null,
      ]);
      return {
        post,
        note,
        channel,
        editor,
        events: events.slice(-5),
        parentNumber: parent?.number ?? null,
      };
    },

    async listNotes(tenant, kind, page) {
      const total = await noteRepository.countNotes(db, tenant.tenantId, kind);
      const pages = pagesOf(total);
      const current = clampPage(page, pages);
      const notes = await noteRepository.listNotes(db, tenant.tenantId, {
        kind,
        offset: current * PAGE_SIZE,
        limit: PAGE_SIZE,
      });
      const used = await noteRepository.countPostsByNotes(
        db,
        tenant.tenantId,
        notes.map((note) => note.id),
      );
      return {
        items: notes.map((note) => ({ note, usedBy: used.get(note.id) ?? 0 })),
        total,
        page: current,
        pages,
      };
    },

    async getNoteCard(tenant, noteNumber) {
      const note = await noteRepository.findNoteByNumber(db, tenant.tenantId, noteNumber);
      if (!note) return null;
      const used = await noteRepository.countPostsByNotes(db, tenant.tenantId, [note.id]);
      return { note, usedBy: used.get(note.id) ?? 0 };
    },

    async getPostSummary(tenantId, postId) {
      const post = await postRepository.findPostById(db, tenantId, postId);
      if (!post) return null;
      const note = post.noteId
        ? await noteRepository.findNoteById(db, tenantId, post.noteId)
        : null;
      return toSummary(post, note?.title ?? null);
    },

    async listPostsInRange(tenantId, query) {
      const rows = await postRepository.listPostsInRange(db, tenantId, query);
      return rows.map((row) => toSummary(row, row.noteTitle));
    },

    async listScheduleForFeed(tenantId, channelIds, from, to) {
      const rows = await postRepository.listPostsInRange(db, tenantId, {
        channelIds: [...channelIds],
        from,
        to,
        statuses: ["scheduled", "publishing", "published"],
      });
      const uniqueChannelIds = [
        ...new Set(rows.flatMap((row) => (row.channelId ? [row.channelId] : []))),
      ];
      const channelRows = await Promise.all(
        uniqueChannelIds.map(async (channelId): Promise<readonly [string, ChannelView | null]> => [
          channelId,
          await channels.getChannel({ tenantId }, channelId),
        ]),
      );
      const channelById = new Map(channelRows);
      const feed = rows.flatMap((row) => {
        const at = row.publishedAt ?? row.publishAt;
        if (!at || !row.channelId) return [];
        const firstLine = row.noteText?.split(/\r?\n/, 1)[0]?.trim() ?? "";
        const title = row.noteTitle ?? (firstLine === "" ? null : firstLine.slice(0, 60));
        const channel = row.channelId ? channelById.get(row.channelId) : null;
        const firstMessageId = row.messageIds[0];
        const messageLink =
          row.status === "published" && channel?.username && firstMessageId !== undefined
            ? `https://t.me/${channel.username}/${firstMessageId}`
            : null;
        return [
          {
            postId: row.id,
            channelId: row.channelId,
            kind: row.kind,
            status: row.status as "scheduled" | "publishing" | "published",
            at,
            title,
            messageLink,
          },
        ];
      });
      log.debug(
        { tenantId, channels: channelIds.length, posts: feed.length },
        "feed schedule loaded",
      );
      return feed;
    },

    async getPostContent(tenantId, postId) {
      const post = await postRepository.findPostById(db, tenantId, postId);
      if (!post?.noteId) return null;
      return (await noteRepository.findNoteById(db, tenantId, post.noteId))?.content ?? null;
    },

    async listRecentPublishedTexts(tenantId, channelId, limit) {
      return postRepository.listRecentPublishedTexts(db, tenantId, channelId, limit);
    },

    async findImportedOriginalIds(tenantId, importSource, originalChatId) {
      const rows = await db
        .select({
          originalMessageId: sql<string | null>`${notes.content}->'meta'->>'originalMessageId'`,
        })
        .from(notes)
        .where(
          and(
            eq(notes.tenantId, tenantId),
            sql`${notes.content}->'meta'->>'importSource' = ${importSource}`,
            sql`${notes.content}->'meta'->>'originalChatId' = ${String(originalChatId)}`,
          ),
        );
      return new Set(
        rows.flatMap((row) => {
          const id = Number(row.originalMessageId);
          return Number.isSafeInteger(id) ? [id] : [];
        }),
      );
    },
  };
  return service;
}
