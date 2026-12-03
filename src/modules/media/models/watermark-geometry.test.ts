import { describe, expect, it } from "vitest";

import { margin, overlayPosition, overlayWidth } from "./watermark-geometry.js";

const base = { width: 1000, height: 500 };
const overlay = { width: 200, height: 50 };

describe("watermark geometry", () => {
  it.each([
    ["top-left", { left: 15, top: 15 }],
    ["top-center", { left: 400, top: 15 }],
    ["top-right", { left: 785, top: 15 }],
    ["middle-left", { left: 15, top: 225 }],
    ["center", { left: 400, top: 225 }],
    ["middle-right", { left: 785, top: 225 }],
    ["bottom-left", { left: 15, top: 435 }],
    ["bottom-center", { left: 400, top: 435 }],
    ["bottom-right", { left: 785, top: 435 }],
  ] as const)("places %s", (position, expected) => {
    expect(overlayPosition(base, overlay, position, 15)).toEqual(expected);
  });

  it("clamps an oversized overlay inside the base", () => {
    const small = { width: 100, height: 50 };
    for (const position of [
      "top-left",
      "top-center",
      "top-right",
      "middle-left",
      "center",
      "middle-right",
      "bottom-left",
      "bottom-center",
      "bottom-right",
    ] as const) {
      expect(overlayPosition(small, overlay, position, margin(small))).toEqual({ left: 0, top: 0 });
    }
  });

  it("scales the overlay width with a 16px floor", () => {
    expect(overlayWidth(base, 25)).toBe(250);
    expect(overlayWidth({ width: 20, height: 20 }, 5)).toBe(16);
    expect(margin(base)).toBe(15);
  });
});
