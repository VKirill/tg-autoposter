/**
 * True for IANA zone names such as `Europe/Moscow` and for `UTC`.
 * `Intl.supportedValuesOf("timeZone")` omits `UTC` and newer aliases such as
 * `Europe/Kyiv`, so validity is checked by constructing a formatter.
 */
export function isValidTimeZone(value: string): boolean {
  if (value !== "UTC" && !value.includes("/")) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
