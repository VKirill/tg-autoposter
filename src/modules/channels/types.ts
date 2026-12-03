import type { Api } from "grammy";

import type { DbOrTx } from "../../infrastructure/db/index.js";
import type { Locale } from "../../infrastructure/i18n/index.js";
import type { ChannelKind, DeactivationReason } from "./models/channel-kind.js";
import type { BotRightsSnapshot } from "./models/channel-rights.js";
import type { ChannelSettings } from "./models/channel-settings.js";

/** A tenant bot's API and identity, without its token. */
export interface BotHandle {
  readonly api: Api;
  readonly telegramBotId: number;
  readonly username: string;
}

export type BotApiProvider = (botId: string) => Promise<BotHandle | null>;

/** What the channels module needs from the tenants module (adapter in `src/apps/`). */
export interface TenantDirectory {
  /** Owner and tenant admins. */
  listTenantAdminIds(tenantId: string): Promise<readonly number[]>;
  getUserLocale(telegramUserId: number): Promise<Locale>;
  describeUser(
    telegramUserId: number,
  ): Promise<{ firstName: string | null; username: string | null } | null>;
  /** Display names for reports: `@username`, else first name, else `id<telegramUserId>`. */
  getDisplayNames(telegramUserIds: readonly number[]): Promise<Map<number, string>>;
  /** Per-tenant human numbers; `kind` is free text (`channel`, `post`, ...). */
  nextTenantNumber(db: DbOrTx, tenantId: string, kind: string): Promise<number>;
}

export interface ChannelView {
  readonly id: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly number: number;
  readonly telegramChatId: number;
  readonly kind: ChannelKind;
  readonly title: string;
  readonly username: string | null;
  readonly timezone: string;
  readonly isActive: boolean;
  readonly deactivatedReason: DeactivationReason | null;
  readonly discussionChatId: number | null;
  readonly rights: BotRightsSnapshot;
  readonly rightsCheckedAt: Date;
  readonly settings: ChannelSettings;
}
