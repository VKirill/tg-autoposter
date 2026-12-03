import type { Queue } from "bullmq";

import type { Database } from "../../../infrastructure/db/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import { jobIdFor, removeJob, scheduleJob } from "../../../infrastructure/queue/index.js";
import {
  DomainError,
  err,
  ok,
  systemClock,
  type Clock,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelView, ChannelsApi, TenantDirectory } from "../../channels/index.js";
import type { PostContentJson, PostsApi } from "../../posts/index.js";
import { broadcastRepository } from "../repositories/broadcast-repository.js";
import { subscriberRepository } from "../repositories/subscriber-repository.js";
import type { BroadcastRow } from "../schema.js";

export interface BroadcastService {
  listChannelsForBroadcast(tenant: TenantContext): Promise<readonly ChannelView[]>;
  estimateAudience(tenant: TenantContext, channelIds: readonly string[]): Promise<number>;
  createDraft(
    tenant: TenantContext,
    content: PostContentJson,
  ): Promise<Result<{ id: string; number: number }, DomainError>>;
  schedule(
    tenant: TenantContext,
    id: string,
    channelIds: readonly string[],
    sendAt: Date | "now",
  ): Promise<Result<void, DomainError>>;
  cancel(tenant: TenantContext, number: number): Promise<Result<void, DomainError>>;
  card(tenant: TenantContext, number: number): Promise<Result<BroadcastRow, DomainError>>;
  listRecent(tenant: TenantContext, page: number, limit?: number): Promise<readonly BroadcastRow[]>;
  discardDraft(tenant: TenantContext, id: string): Promise<Result<void, DomainError>>;
}

export interface BroadcastServiceDeps {
  readonly db: Database;
  readonly audienceQueue: Queue;
  readonly channels: Pick<
    ChannelsApi,
    "listChannelsWithPermission" | "hasAnyPermission" | "requirePermission"
  >;
  readonly posts: Pick<PostsApi, "validateContent" | "contentToSendPlan">;
  readonly tenantDirectory: Pick<TenantDirectory, "nextTenantNumber">;
  readonly logger: Logger;
  readonly clock?: Clock;
}

function forbidden(): DomainError {
  return new DomainError("permission_forbidden", "channels-error-forbidden", {
    permission: "broadcast",
  });
}

function notFound(): DomainError {
  return new DomainError("broadcast_not_found", "common-error-not-found");
}

function unavailable(): DomainError {
  return new DomainError("broadcast_unavailable", "common-error-expired");
}

function invalidContent(): DomainError {
  return new DomainError("broadcast_content_invalid", "common-error-generic");
}

function permissionError(error: DomainError): DomainError {
  return error.code === "permission_forbidden" ? forbidden() : error;
}

export function createBroadcastService(deps: BroadcastServiceDeps): BroadcastService {
  const log = deps.logger.child({ component: "broadcast-service" });
  const clock = deps.clock ?? systemClock;

  function loggerFor(tenant: TenantContext, broadcastId?: string, number?: number) {
    return childLogger(log, {
      tenantId: tenant.tenantId,
      botId: tenant.botId,
      ...(broadcastId ? { broadcastId } : {}),
      ...(number !== undefined ? { number } : {}),
    });
  }

  async function listChannelsForBroadcast(tenant: TenantContext) {
    return deps.channels.listChannelsWithPermission(tenant, "broadcast");
  }

  function validateDraftContent(content: PostContentJson): DomainError | null {
    const issues = deps.posts.validateContent(content);
    const errorIssue = issues.find((issue) => issue.severity === "error");
    if (errorIssue) {
      return new DomainError("broadcast_content_invalid", `posts-issue-${errorIssue.code}`, {
        ...errorIssue.params,
      });
    }
    if (content.media.length < 2) return null;
    const [issue] = issues;
    if (issue) {
      return new DomainError("broadcast_content_invalid", `posts-issue-${issue.code}`, {
        ...issue.params,
      });
    }
    try {
      const [step] = deps.posts.contentToSendPlan(content, {});
      if (step?.method !== "sendMediaGroup") return invalidContent();
    } catch {
      return invalidContent();
    }
    return null;
  }

  async function loadOwnedBroadcast(
    tenant: TenantContext,
    number: number,
  ): Promise<Result<BroadcastRow, DomainError>> {
    const broadcast = await broadcastRepository.getByNumber(deps.db, tenant.tenantId, number);
    if (!broadcast || broadcast.botId !== tenant.botId) return err(notFound());
    return ok(broadcast);
  }

  async function assertBroadcastPermission(
    tenant: TenantContext,
    channelIds: readonly string[],
  ): Promise<Result<true, DomainError>> {
    const allowed = await listChannelsForBroadcast(tenant);
    if (allowed.some((channel) => channelIds.includes(channel.id))) return ok(true);
    return err(forbidden());
  }

  return {
    listChannelsForBroadcast,

    async estimateAudience(tenant, channelIds) {
      const allowed = await listChannelsForBroadcast(tenant);
      const allowedIds = new Set(allowed.map((channel) => channel.id));
      const ids = [...new Set(channelIds)].filter((id) => allowedIds.has(id));
      return subscriberRepository.countAudience(deps.db, tenant.tenantId, ids);
    },

    async createDraft(tenant, content) {
      if ((await listChannelsForBroadcast(tenant)).length === 0) return err(forbidden());
      const invalid = validateDraftContent(content);
      if (invalid) return err(invalid);
      const row = await deps.db.transaction(async (tx) => {
        const number = await deps.tenantDirectory.nextTenantNumber(
          tx,
          tenant.tenantId,
          "broadcast",
        );
        return broadcastRepository.create(tx, tenant.tenantId, {
          botId: tenant.botId,
          number,
          channelIds: [],
          content,
          createdBy: tenant.actorTelegramId,
        });
      });
      return ok({ id: row.id, number: row.number });
    },

    async schedule(tenant, id, channelIds, sendAt) {
      const broadcast = await broadcastRepository.getById(deps.db, id);
      if (
        !broadcast ||
        broadcast.tenantId !== tenant.tenantId ||
        broadcast.botId !== tenant.botId
      ) {
        return err(notFound());
      }
      const uniqueIds = [...new Set(channelIds)];
      if (uniqueIds.length === 0) {
        return err(new DomainError("broadcast_no_channels", "audience-broadcast-empty"));
      }
      for (const channelId of uniqueIds) {
        const permission = await deps.channels.requirePermission(tenant, channelId, "broadcast");
        if (!permission.ok) return err(permissionError(permission.error));
      }
      const delayMs = sendAt === "now" ? 0 : sendAt.getTime() - clock.nowMs();
      if (sendAt !== "now" && delayMs <= 0) {
        return err(new DomainError("broadcast_time_past", "audience-broadcast-time-past"));
      }
      const scheduled = await broadcastRepository.transition(
        deps.db,
        tenant.tenantId,
        id,
        ["draft"],
        "scheduled",
        {
          channelIds: uniqueIds,
          sendAt: sendAt === "now" ? null : sendAt,
        },
      );
      if (!scheduled) return err(unavailable());
      const jobId = jobIdFor("broadcast", id);
      await scheduleJob(
        deps.audienceQueue,
        "broadcast",
        { broadcastId: id },
        {
          jobId,
          delayMs: Math.max(0, delayMs),
        },
      );
      loggerFor(tenant, id, scheduled.number).info(
        { delayMs: Math.max(0, delayMs), channels: uniqueIds.length },
        "broadcast scheduled",
      );
      return ok(undefined);
    },

    async cancel(tenant, number) {
      const loaded = await loadOwnedBroadcast(tenant, number);
      if (!loaded.ok) return loaded;
      const broadcast = loaded.value;
      const permission = await assertBroadcastPermission(tenant, broadcast.channelIds);
      if (!permission.ok) return err(permission.error);
      if (broadcast.status === "cancelled") return ok(undefined);
      const wasScheduled = broadcast.status === "scheduled";
      const updated = await broadcastRepository.transition(
        deps.db,
        tenant.tenantId,
        broadcast.id,
        ["scheduled", "sending"],
        "cancelled",
        { finishedAt: clock.now() },
      );
      if (!updated) return err(unavailable());
      if (wasScheduled) {
        await removeJob(deps.audienceQueue, jobIdFor("broadcast", broadcast.id));
      }
      loggerFor(tenant, broadcast.id, broadcast.number).info("broadcast cancelled");
      return ok(undefined);
    },

    async card(tenant, number) {
      const loaded = await loadOwnedBroadcast(tenant, number);
      if (!loaded.ok) return loaded;
      const permission = await assertBroadcastPermission(tenant, loaded.value.channelIds);
      if (!permission.ok) return err(permission.error);
      return loaded;
    },

    async listRecent(tenant, page, limit = 10) {
      if (!(await deps.channels.hasAnyPermission(tenant, "broadcast"))) return [];
      const safePage = Math.max(0, Math.floor(page));
      return broadcastRepository.listRecent(
        deps.db,
        tenant.tenantId,
        tenant.botId,
        limit,
        safePage * limit,
      );
    },

    async discardDraft(tenant, id) {
      if (!(await deps.channels.hasAnyPermission(tenant, "broadcast"))) return err(forbidden());
      const broadcast = await broadcastRepository.getById(deps.db, id);
      if (
        !broadcast ||
        broadcast.tenantId !== tenant.tenantId ||
        broadcast.botId !== tenant.botId
      ) {
        return err(notFound());
      }
      if (broadcast.status !== "draft") return err(unavailable());
      const removed = await broadcastRepository.removeDraft(deps.db, tenant.tenantId, id);
      if (!removed) return err(unavailable());
      return ok(undefined);
    },
  };
}
