import { isValidTimeZone } from "../../../shared/index.js";

/** Time zones offered as buttons. The index is used in callback data: append only. */
export const COMMON_TIMEZONES = [
  "Europe/Kaliningrad",
  "Europe/Moscow",
  "Europe/Samara",
  "Asia/Yekaterinburg",
  "Asia/Omsk",
  "Asia/Novosibirsk",
  "Asia/Krasnoyarsk",
  "Asia/Irkutsk",
  "Asia/Yakutsk",
  "Asia/Vladivostok",
  "Asia/Magadan",
  "Asia/Kamchatka",
  "Europe/Minsk",
  "Europe/Kyiv",
  "Asia/Almaty",
  "Asia/Tashkent",
  "Asia/Tbilisi",
  "Asia/Yerevan",
  "Europe/Istanbul",
  "Europe/Berlin",
  "Europe/London",
  "UTC",
  "America/New_York",
  "Asia/Dubai",
] as const;

export { isValidTimeZone };

/** `UTC+3`, `UTC-5`, `UTC` for the zone at the given moment. */
export function formatUtcOffset(timeZone: string, at: Date): string {
  const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "shortOffset" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
  const offset = (part ?? "").replace(/^(GMT|UTC)/, "");
  return offset === "" || offset === "+0" || offset === "-0" ? "UTC" : `UTC${offset}`;
}
