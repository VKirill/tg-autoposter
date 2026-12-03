import { describe, expect, it } from "vitest";

import { itemsNeedingWatermark, mediaKey } from "./media-plan.js";

const item = (type: string, fileUniqueId: string) => ({ type, fileUniqueId });

describe("media plan", () => {
  it("changes the key when ids or their order change", () => {
    const a = { media: [item("photo", "a"), item("video", "b")] };
    const b = { media: [item("video", "b"), item("photo", "a")] };
    const c = { media: [item("photo", "a"), item("video", "c")] };
    expect(mediaKey(a)).toHaveLength(16);
    expect(mediaKey(a)).not.toBe(mediaKey(b));
    expect(mediaKey(a)).not.toBe(mediaKey(c));
  });

  it("never treats documents or audio as watermarkable", () => {
    const content = {
      media: [item("document", "d"), item("audio", "a"), item("photo", "p")],
    };
    expect(itemsNeedingWatermark(content, new Set())).toEqual([content.media[2]]);
  });

  it("skips originals that already have processed rows", () => {
    const content = { media: [item("photo", "p"), item("video", "v")] };
    expect(itemsNeedingWatermark(content, new Set(["p"]))).toEqual([content.media[1]]);
  });
});
