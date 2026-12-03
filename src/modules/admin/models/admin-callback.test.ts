import { describe, expect, it } from "vitest";

import { CALLBACK_DATA_MAX_BYTES } from "../../../shared/index.js";
import {
  ADMIN_CALLBACK_ACTIONS,
  formatAdminCallback,
  parseAdminCallback,
} from "./admin-callback.js";

const HEX = "0123456789abcdef0123456789abcdef";
const NUMERIC_ACTIONS = new Set(["home", "stats", "bots", "annnew"]);

describe("admin callback data", () => {
  it("round-trips every action and stays within the Telegram limit", () => {
    for (const action of ADMIN_CALLBACK_ACTIONS) {
      const arg = NUMERIC_ACTIONS.has(action) ? "0" : HEX;
      const formatted = formatAdminCallback(action, arg);
      expect(Buffer.byteLength(formatted, "utf8")).toBeLessThanOrEqual(CALLBACK_DATA_MAX_BYTES);
      expect(parseAdminCallback(formatted)).toEqual({ action, arg });
    }
  });

  it.each(["adm|bot|xyz", "adm|nope|0", `foo|bot|${HEX}`, "adm|bot", `adm|home|${HEX}`])(
    "rejects invalid callback data %s",
    (data) => {
      expect(parseAdminCallback(data)).toBeNull();
    },
  );
});
