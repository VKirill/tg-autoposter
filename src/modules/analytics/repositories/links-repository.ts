import { and, asc, count, eq, inArray, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { linkClicks, trackedLinks, type LinkClickRow, type TrackedLinkRow } from "../schema.js";

export interface UpsertTrackedLinkInput {
  readonly tenantId: string;
  readonly postId: string;
  readonly buttonIndex: number;
  readonly targetUrl: string;
  readonly code: string;
}

export interface InsertLinkClickInput {
  readonly tenantId: string;
  readonly code: string;
  readonly at: Date;
  readonly telegramUserId: number | null;
}

export interface LinkButtonClicks {
  readonly buttonIndex: number;
  readonly targetUrl: string;
  readonly clicks: number;
}

/** Tracked URL buttons and their clicks; tenant-scoped except the public code lookup. */
export const linksRepository = {
  /**
   * Keeps the existing code when the button already exists and refreshes only its target.
   * A collision of a newly generated `code` is not handled here: the service retries with another code.
   */
  async upsertLink(db: DbOrTx, input: UpsertTrackedLinkInput): Promise<string> {
    const [row] = await db
      .insert(trackedLinks)
      .values(input)
      .onConflictDoUpdate({
        target: [trackedLinks.postId, trackedLinks.buttonIndex],
        set: { targetUrl: sql`excluded.target_url` },
      })
      .returning({ code: trackedLinks.code });
    if (!row) throw new Error("tracked link upsert returned no row");
    return row.code;
  },

  /** No tenant filter: the public redirect resolves an unguessable random code before it knows the tenant. */
  async findByCode(db: DbOrTx, code: string): Promise<TrackedLinkRow | null> {
    const [row] = await db.select().from(trackedLinks).where(eq(trackedLinks.code, code));
    return row ?? null;
  },

  async insertClick(db: DbOrTx, input: InsertLinkClickInput): Promise<LinkClickRow> {
    const [row] = await db.insert(linkClicks).values(input).returning();
    if (!row) throw new Error("link click insert returned no row");
    return row;
  },

  /** Click count per tracked button of one post, including buttons with zero clicks. */
  async clicksByButton(db: DbOrTx, tenantId: string, postId: string): Promise<LinkButtonClicks[]> {
    const rows = await db
      .select({
        buttonIndex: trackedLinks.buttonIndex,
        targetUrl: trackedLinks.targetUrl,
        clicks: count(linkClicks.id),
      })
      .from(trackedLinks)
      .leftJoin(linkClicks, eq(linkClicks.code, trackedLinks.code))
      .where(and(eq(trackedLinks.tenantId, tenantId), eq(trackedLinks.postId, postId)))
      .groupBy(trackedLinks.buttonIndex, trackedLinks.targetUrl, trackedLinks.code)
      .orderBy(asc(trackedLinks.buttonIndex));
    return rows;
  },

  async totalClicks(db: DbOrTx, tenantId: string, postIds: readonly string[]): Promise<number> {
    if (postIds.length === 0) return 0;
    const [row] = await db
      .select({ value: count() })
      .from(linkClicks)
      .innerJoin(trackedLinks, eq(trackedLinks.code, linkClicks.code))
      .where(
        and(
          eq(linkClicks.tenantId, tenantId),
          eq(trackedLinks.tenantId, tenantId),
          inArray(trackedLinks.postId, [...postIds]),
        ),
      );
    return row?.value ?? 0;
  },
};
