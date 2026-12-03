import { describe, expect, it } from "vitest";

import { InvalidJobIdError, assertValidJobId, jobIdFor } from "./job-ids.js";

const UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("jobIdFor", () => {
  it("joins kind and parts with dashes", () => {
    expect(jobIdFor("publish", UUID)).toBe(`publish-${UUID}`);
    expect(jobIdFor("welcome", UUID, 2)).toBe(`welcome-${UUID}-2`);
    expect(jobIdFor("delete-reminder", UUID)).toBe(`delete-reminder-${UUID}`);
  });

  it.each([
    ["kind with upper case", () => jobIdFor("Publish", UUID)],
    ["kind with a colon", () => jobIdFor("a:b", UUID)],
    ["part with a colon", () => jobIdFor("publish", `x:${UUID}`)],
    ["empty part", () => jobIdFor("publish", "")],
  ])("rejects %s", (_label, build) => {
    expect(build).toThrow(InvalidJobIdError);
  });
});

describe("assertValidJobId", () => {
  it("rejects empty, colon and all-digit ids", () => {
    expect(() => assertValidJobId("")).toThrow(InvalidJobIdError);
    expect(() => assertValidJobId("publish:1")).toThrow(InvalidJobIdError);
    expect(() => assertValidJobId("123")).toThrow(InvalidJobIdError);
    expect(() => assertValidJobId("publish-1")).not.toThrow();
  });
});
