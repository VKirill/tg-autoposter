/** Callback data of the instance admin panel (`adm|<action>|<arg>`, at most 64 bytes). */
export const ADMIN_CALLBACK_ACTIONS = [
  "home",
  "stats",
  "bots",
  "bot",
  "botoff",
  "botoff!",
  "boton",
  "tenoff",
  "tenoff!",
  "tenon",
  "annnew",
  "annsend",
  "anncancel",
] as const;

export type AdminCallbackAction = (typeof ADMIN_CALLBACK_ACTIONS)[number];

const ACTIONS = new Set<string>(ADMIN_CALLBACK_ACTIONS);
const HEX_ID = /^[0-9a-f]{32}$/;
const NUMERIC_ARG = /^[0-9]+$/;
const HEX_ACTIONS = new Set<AdminCallbackAction>([
  "bot",
  "botoff",
  "botoff!",
  "boton",
  "tenoff",
  "tenoff!",
  "tenon",
  "annsend",
  "anncancel",
]);

export function formatAdminCallback(action: AdminCallbackAction, arg: string | number): string {
  return `adm|${action}|${String(arg)}`;
}

export function parseAdminCallback(
  data: string,
): { action: AdminCallbackAction; arg: string } | null {
  const parts = data.split("|");
  if (parts.length !== 3 || parts[0] !== "adm") return null;
  const action = parts[1] ?? "";
  const arg = parts[2] ?? "";
  if (!ACTIONS.has(action)) return null;
  const typed = action as AdminCallbackAction;
  if (HEX_ACTIONS.has(typed)) return HEX_ID.test(arg) ? { action: typed, arg } : null;
  return NUMERIC_ARG.test(arg) ? { action: typed, arg } : null;
}

export function uuidToHex(id: string): string {
  return id.replaceAll("-", "").toLowerCase();
}

export function hexToUuid(hex: string): string {
  if (!HEX_ID.test(hex)) throw new Error("admin callback id is not 32 hex characters");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
