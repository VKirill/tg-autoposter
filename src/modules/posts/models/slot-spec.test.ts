import { describe, expect, it } from "vitest";

import { parseSlotSpec } from "./slot-spec.js";

function spec(input: string) {
  const result = parseSlotSpec(input);
  if (!result.ok) throw new Error(`expected a spec for "${input}"`);
  return result.value;
}

describe("parseSlotSpec", () => {
  it("weekday range with two times", () => {
    expect(spec("пн-пт 09:00 18:00")).toEqual({
      weekdays: [0, 1, 2, 3, 4],
      minutes: [540, 1080],
      profile: "regular",
    });
  });

  it("daily and every day", () => {
    expect(spec("ежедневно 12:00").weekdays).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(spec("каждый день 12:00").weekdays).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(spec("Daily 12:00").minutes).toEqual([720]);
  });

  it("ad profile", () => {
    expect(spec("сб 11:00 реклама")).toEqual({ weekdays: [5], minutes: [660], profile: "ad" });
    expect(spec("sun 8:30 ad").profile).toBe("ad");
  });

  it("comma-separated days", () => {
    expect(spec("mon,wed,fri 10:00").weekdays).toEqual([0, 2, 4]);
    expect(spec("пн, ср 10:00").weekdays).toEqual([0, 2]);
  });

  it("weekend group with comma-separated times, sorted and unique", () => {
    expect(spec("weekends 21:00, 9:00, 9:00")).toEqual({
      weekdays: [5, 6],
      minutes: [540, 1260],
      profile: "regular",
    });
    expect(spec("выходные 10:00").weekdays).toEqual([5, 6]);
    expect(spec("будни 10:00").weekdays).toEqual([0, 1, 2, 3, 4]);
  });

  it("range across Sunday", () => {
    expect(spec("пт-пн 10:00").weekdays).toEqual([0, 4, 5, 6]);
  });

  it.each(["пн 25:00", "пн 10:60", "пн", "10:00", "", "funday 10:00", "пн-xx 10:00", "реклама"])(
    "rejects %j",
    (input) => {
      expect(parseSlotSpec(input)).toEqual({ ok: false, error: { code: "slot_spec_invalid" } });
    },
  );
});
