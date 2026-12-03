import { describe, expect, it } from "vitest";

import { tenantLogContext, type TenantContext } from "./tenant-context.js";

describe("tenantLogContext", () => {
  it("returns only the tenant and bot ids", () => {
    const ctx: TenantContext = {
      tenantId: "11111111-1111-4111-8111-111111111111",
      botId: "22222222-2222-4222-8222-222222222222",
      actorTelegramId: 123456,
      role: "editor",
    };
    expect(tenantLogContext(ctx)).toStrictEqual({ tenantId: ctx.tenantId, botId: ctx.botId });
  });
});
