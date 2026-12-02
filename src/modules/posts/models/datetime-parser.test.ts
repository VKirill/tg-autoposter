import { describe, expect, it } from "vitest";

import { parseDateTime } from "./datetime-parser.js";

const now = new Date("2026-11-25T10:00:00+03:00");
const moscow = { now, timezone: "Europe/Moscow" };

function at(input: string, context = moscow): string {
  const result = parseDateTime(input, context);
  if (!result.ok) throw new Error(`expected a date for "${input}", got ${result.error.code}`);
  return result.value.toISOString();
}

function code(input: string, context = moscow): string {
  const result = parseDateTime(input, context);
  if (result.ok) throw new Error(`expected an error for "${input}"`);
  return result.error.code;
}

describe("parseDateTime", () => {
  it.each([
    ["26.11 11:00", "2026-11-26T08:00:00.000Z"],
    ["26.11.2026 11:00", "2026-11-26T08:00:00.000Z"],
    ["26.11.26 11:00", "2026-11-26T08:00:00.000Z"],
    ["  26.11,  11:00 ", "2026-11-26T08:00:00.000Z"],
    ["завтра 9:00", "2026-11-26T06:00:00.000Z"],
    ["Завтра 09:00", "2026-11-26T06:00:00.000Z"],
    ["tomorrow 9:00", "2026-11-26T06:00:00.000Z"],
    ["послезавтра 9:00", "2026-11-27T06:00:00.000Z"],
    ["сегодня 18:30", "2026-11-25T15:30:00.000Z"],
    ["today 18:30", "2026-11-25T15:30:00.000Z"],
    ["09:30", "2026-11-26T06:30:00.000Z"],
    ["18:00", "2026-11-25T15:00:00.000Z"],
    ["+2h", "2026-11-25T09:00:00.000Z"],
    ["+30m", "2026-11-25T07:30:00.000Z"],
    ["+1д", "2026-11-26T07:00:00.000Z"],
    ["через 2 часа", "2026-11-25T09:00:00.000Z"],
    ["через час", "2026-11-25T08:00:00.000Z"],
    ["через 15 минут", "2026-11-25T07:15:00.000Z"],
    ["in 30 minutes", "2026-11-25T07:30:00.000Z"],
    ["in 2 days", "2026-11-27T07:00:00.000Z"],
    ["20.10 10:00", "2027-10-20T07:00:00.000Z"],
  ])("%s → %s", (input, expected) => {
    expect(at(input)).toBe(expected);
  });

  it.each([
    ["сегодня 9:00", "datetime_in_past"],
    ["20.11 10:00", "datetime_in_past"],
    ["+0m", "datetime_in_past"],
    ["31.02 10:00", "datetime_invalid"],
    ["26.11 25:00", "datetime_invalid"],
    ["завтра 9:60", "datetime_invalid"],
    ["hello", "datetime_unrecognized"],
    ["", "datetime_unrecognized"],
    ["через много часов", "datetime_unrecognized"],
  ])("%s → %s", (input, expected) => {
    expect(code(input)).toBe(expected);
  });

  it("reads times in the channel time zone", () => {
    expect(at("26.11 11:00", { now, timezone: "Asia/Vladivostok" })).toBe(
      "2026-11-26T01:00:00.000Z",
    );
  });

  it("follows the US daylight saving change", () => {
    // 2027-03-14 02:00 New York clocks jump to 03:00 (EST -5 → EDT -4).
    const ny = { now: new Date("2027-03-13T17:00:00Z"), timezone: "America/New_York" };
    expect(at("завтра 12:00", ny)).toBe("2027-03-14T16:00:00.000Z");
    expect(at("13.03 18:00", ny)).toBe("2027-03-13T23:00:00.000Z");
    // A local time inside the gap shifts forward by an hour.
    expect(at("14.03 02:30", ny)).toBe("2027-03-14T07:30:00.000Z");
  });
});
