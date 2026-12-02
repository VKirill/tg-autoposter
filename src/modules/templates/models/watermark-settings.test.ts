import { describe, expect, it } from "vitest";

import { validateWatermarkSettings, watermarkSettingsHash } from "./watermark-settings.js";

const valid = {
  kind: "text" as const,
  text: "hello",
  position: "bottom-right" as const,
  opacityPercent: 60,
  scalePercent: 25,
};

describe("watermark settings", () => {
  it("accepts valid text settings and keeps the hash stable", () => {
    const result = validateWatermarkSettings(valid);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(watermarkSettingsHash(result.value)).toBe(watermarkSettingsHash(valid));
      expect(watermarkSettingsHash(result.value)).toHaveLength(16);
    }
  });

  it.each([
    ["empty text", { ...valid, text: "" }],
    ["65-character text", { ...valid, text: "x".repeat(65) }],
    ["opacity 9", { ...valid, opacityPercent: 9 }],
    ["opacity 101", { ...valid, opacityPercent: 101 }],
    ["scale 4", { ...valid, scalePercent: 4 }],
    ["scale 51", { ...valid, scalePercent: 51 }],
    ["image without file id", { ...valid, kind: "image", imageFileUniqueId: "u", imageBotId: "b" }],
  ])("rejects %s", (_name, input) => {
    expect(validateWatermarkSettings(input).ok).toBe(false);
  });

  it("accepts a complete image watermark", () => {
    expect(
      validateWatermarkSettings({
        ...valid,
        kind: "image",
        imageFileId: "f",
        imageFileUniqueId: "u",
        imageBotId: "b",
      }).ok,
    ).toBe(true);
  });
});
