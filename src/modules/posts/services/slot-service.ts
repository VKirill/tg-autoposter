import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  DomainError,
  err,
  ok,
  tenantLogContext,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi, ChannelView } from "../../channels/index.js";
import type { SlotSpec } from "../models/slot-spec.js";
import { slotRepository } from "../repositories/slot-repository.js";
import type { SlotRow } from "../schema.js";
import { scheduleErrors } from "./post-errors.js";

export const MAX_SLOTS_PER_CHANNEL = 100;

export interface ChannelSlots {
  readonly channel: ChannelView;
  readonly slots: readonly SlotRow[];
}

export interface SlotService {
  addSlots(
    tenant: TenantContext,
    channelNo: number,
    spec: SlotSpec,
  ): Promise<Result<{ channel: ChannelView; added: number }, DomainError>>;
  listSlots(tenant: TenantContext, channelNo: number): Promise<Result<ChannelSlots, DomainError>>;
  removeSlot(tenant: TenantContext, slotId: string): Promise<Result<ChannelView, DomainError>>;
}

export interface SlotServiceDeps {
  readonly db: Database;
  readonly channels: ChannelsApi;
  readonly logger: Logger;
}

const channelNotFound = () => new DomainError("channel_not_found", "channels-error-not-found");
const slotKey = (weekday: number, minute: number, profile: string) =>
  `${weekday}:${minute}:${profile}`;

/** The weekly publishing grid of a channel (`manage_channel` permission). */
export function createSlotService(deps: SlotServiceDeps): SlotService {
  const { db, channels } = deps;
  const log = deps.logger.child({ component: "slots" });

  async function managedChannel(
    tenant: TenantContext,
    channel: ChannelView | null,
  ): Promise<Result<ChannelView, DomainError>> {
    if (!channel) return err(channelNotFound());
    const permitted = await channels.requirePermission(tenant, channel.id, "manage_channel");
    return permitted.ok ? ok(channel) : permitted;
  }

  return {
    async addSlots(tenant, channelNo, spec) {
      const channel = await managedChannel(
        tenant,
        await channels.getChannelByNumber(tenant, channelNo),
      );
      if (!channel.ok) return channel;
      const existing = await slotRepository.listSlots(db, tenant.tenantId, channel.value.id);
      const known = new Set(existing.map((s) => slotKey(s.weekday, s.minuteOfDay, s.profile)));
      const rows = spec.weekdays.flatMap((weekday) =>
        spec.minutes.map((minuteOfDay) => ({
          tenantId: tenant.tenantId,
          channelId: channel.value.id,
          weekday,
          minuteOfDay,
          profile: spec.profile,
        })),
      );
      const fresh = rows.filter(
        (row) => !known.has(slotKey(row.weekday, row.minuteOfDay, row.profile)),
      );
      if (existing.length + fresh.length > MAX_SLOTS_PER_CHANNEL) {
        return err(scheduleErrors.slotsLimit());
      }
      const added = await slotRepository.insertSlots(db, fresh);
      log.info(
        { ...tenantLogContext(tenant), channelId: channel.value.id, count: added },
        "slots added",
      );
      return ok({ channel: channel.value, added });
    },

    async listSlots(tenant, channelNo) {
      const channel = await managedChannel(
        tenant,
        await channels.getChannelByNumber(tenant, channelNo),
      );
      if (!channel.ok) return channel;
      const slots = await slotRepository.listSlots(db, tenant.tenantId, channel.value.id);
      return ok({ channel: channel.value, slots });
    },

    async removeSlot(tenant, slotId) {
      const slot = await slotRepository.findSlotById(db, tenant.tenantId, slotId);
      if (!slot) return err(channelNotFound());
      const channel = await managedChannel(
        tenant,
        await channels.getChannel(tenant, slot.channelId),
      );
      if (!channel.ok) return channel;
      await slotRepository.deleteSlot(db, tenant.tenantId, slotId);
      log.info({ ...tenantLogContext(tenant), channelId: slot.channelId, slotId }, "slot removed");
      return ok(channel.value);
    },
  };
}
