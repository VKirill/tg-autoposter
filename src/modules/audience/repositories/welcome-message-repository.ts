import { and, asc, count, eq, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { DomainError } from "../../../shared/index.js";
import type { PostContentJson } from "../../posts/index.js";
import { welcomeMessages, type WelcomeMessageRow } from "../schema.js";

const MAX_WELCOME_MESSAGES = 5;

export const welcomeMessageRepository = {
  async list(db: DbOrTx, tenantId: string, channelId: string): Promise<WelcomeMessageRow[]> {
    return db
      .select()
      .from(welcomeMessages)
      .where(and(eq(welcomeMessages.tenantId, tenantId), eq(welcomeMessages.channelId, channelId)))
      .orderBy(asc(welcomeMessages.position));
  },

  async insertAtEnd(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    content: PostContentJson,
    delaySeconds: number,
  ): Promise<WelcomeMessageRow> {
    const scope = and(
      eq(welcomeMessages.tenantId, tenantId),
      eq(welcomeMessages.channelId, channelId),
    );
    const [existing] = await db.select({ value: count() }).from(welcomeMessages).where(scope);
    if ((existing?.value ?? 0) >= MAX_WELCOME_MESSAGES) {
      throw new DomainError("audience_welcome_limit", "audience-welcome-limit", {
        max: MAX_WELCOME_MESSAGES,
      });
    }

    const [row] = await db
      .insert(welcomeMessages)
      .values({
        tenantId,
        channelId,
        content,
        delaySeconds,
        position: sql<number>`(
          select coalesce(max(${welcomeMessages.position}), 0) + 1
          from ${welcomeMessages}
          where ${welcomeMessages.tenantId} = ${tenantId}
            and ${welcomeMessages.channelId} = ${channelId}
        )`,
      })
      .returning();
    if (!row) throw new Error("welcome message insert returned no row");
    return row;
  },

  async updateDelay(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    position: number,
    delaySeconds: number,
  ): Promise<WelcomeMessageRow | null> {
    const [row] = await db
      .update(welcomeMessages)
      .set({ delaySeconds, updatedAt: new Date() })
      .where(
        and(
          eq(welcomeMessages.tenantId, tenantId),
          eq(welcomeMessages.channelId, channelId),
          eq(welcomeMessages.position, position),
        ),
      )
      .returning();
    return row ?? null;
  },

  async remove(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    position: number,
  ): Promise<boolean> {
    return db.transaction(async (tx) => {
      const scope = and(
        eq(welcomeMessages.tenantId, tenantId),
        eq(welcomeMessages.channelId, channelId),
      );
      const deleted = await tx
        .delete(welcomeMessages)
        .where(and(scope, eq(welcomeMessages.position, position)))
        .returning({ id: welcomeMessages.id });
      if (deleted.length === 0) return false;

      const remaining = await tx
        .select({ id: welcomeMessages.id, position: welcomeMessages.position })
        .from(welcomeMessages)
        .where(scope)
        .orderBy(asc(welcomeMessages.position))
        .for("update");
      const now = new Date();
      for (const [index, row] of remaining.entries()) {
        const nextPosition = index + 1;
        if (row.position === nextPosition) continue;
        await tx
          .update(welcomeMessages)
          .set({ position: nextPosition, updatedAt: now })
          .where(eq(welcomeMessages.id, row.id));
      }
      return true;
    });
  },

  async getByPosition(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    position: number,
  ): Promise<WelcomeMessageRow | null> {
    const [row] = await db
      .select()
      .from(welcomeMessages)
      .where(
        and(
          eq(welcomeMessages.tenantId, tenantId),
          eq(welcomeMessages.channelId, channelId),
          eq(welcomeMessages.position, position),
        ),
      );
    return row ?? null;
  },
};
