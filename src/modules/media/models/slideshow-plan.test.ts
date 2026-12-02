import { describe, expect, it } from "vitest";

import type { MediaItem, PostContentJson } from "../../posts/index.js";
import {
  buildSlideshowArgs,
  canvasFor,
  slideshowDurationSec,
  slideshowEligibility,
} from "./slideshow-plan.js";

const item = (type: MediaItem["type"], id: string): MediaItem => ({
  type,
  fileId: `f-${id}`,
  fileUniqueId: `u-${id}`,
});

function content(media: readonly MediaItem[]): PostContentJson {
  return {
    version: 1,
    text: "",
    entities: [],
    media: [...media],
    linkPreview: null,
    buttons: [],
    showCaptionAboveMedia: false,
    meta: { sourceMessageIds: [], mediaGroupId: null },
  };
}

const photos = (count: number) =>
  Array.from({ length: count }, (_, index) => item("photo", String(index + 1)));

describe("slideshowEligibility", () => {
  it("accepts albums of 2 and 10 photos", () => {
    expect(slideshowEligibility(content(photos(2)))).toEqual({ ok: true });
    expect(slideshowEligibility(content(photos(10)))).toEqual({ ok: true });
  });

  it("rejects one photo, eleven photos and a mixed album", () => {
    expect(slideshowEligibility(content(photos(1)))).toEqual({
      ok: false,
      reason: "not_album",
    });
    expect(slideshowEligibility(content(photos(11)))).toEqual({
      ok: false,
      reason: "too_many",
    });
    expect(slideshowEligibility(content([item("photo", "p"), item("video", "v")]))).toEqual({
      ok: false,
      reason: "not_photos",
    });
  });
});

describe("canvasFor", () => {
  it("scales landscape and portrait longest sides to 1080 px", () => {
    expect(canvasFor({ width: 4000, height: 3000 })).toEqual({ width: 1080, height: 810 });
    expect(canvasFor({ width: 3000, height: 4000 })).toEqual({ width: 810, height: 1080 });
  });

  it("keeps squares and rounds both sides down to even numbers", () => {
    expect(canvasFor({ width: 1080, height: 1080 })).toEqual({ width: 1080, height: 1080 });
    expect(canvasFor({ width: 1001, height: 777 })).toEqual({ width: 1080, height: 838 });
  });
});

describe("slideshowDurationSec", () => {
  it("subtracts crossfade overlaps", () => {
    expect(slideshowDurationSec(2)).toBe(5.5);
    expect(slideshowDurationSec(10)).toBe(25.5);
  });
});

describe("buildSlideshowArgs", () => {
  it("uses one xfade straight to [out] for two frames", () => {
    const args = buildSlideshowArgs(["a.jpg", "b.jpg"], { width: 1080, height: 810 }, "out.mp4");
    const filter = args[args.indexOf("-filter_complex") + 1];
    expect(filter).toBe(
      "[0:v]fps=30,format=yuv420p,setsar=1,settb=AVTB[s0];" +
        "[1:v]fps=30,format=yuv420p,setsar=1,settb=AVTB[s1];" +
        "[s0][s1]xfade=transition=fade:duration=0.5:offset=2.5[out]",
    );
    expect(args.slice(args.indexOf("-map"))).toEqual([
      "-map",
      "[out]",
      "-r",
      "30",
      "-pix_fmt",
      "yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "23",
      "-an",
      "-movflags",
      "+faststart",
      "out.mp4",
    ]);
  });

  it("chains exact 2.5-second offsets for three frames", () => {
    const args = buildSlideshowArgs(
      ["a.jpg", "b.jpg", "c.jpg"],
      { width: 1080, height: 810 },
      "out.mp4",
    );
    const filter = args[args.indexOf("-filter_complex") + 1] ?? "";
    expect(filter).toContain("offset=2.5[x1]");
    expect(filter).toContain("[x1][s2]xfade=transition=fade:duration=0.5:offset=5[out]");
    expect(filter?.endsWith("[out]")).toBe(true);
  });
});
