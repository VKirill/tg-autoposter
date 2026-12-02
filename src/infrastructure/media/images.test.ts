import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureMediaFixtures, type MediaFixtures } from "../../../test/support/media-fixtures.js";
import { MediaError } from "./errors.js";
import {
  compositeOverlay,
  fitIntoCanvas,
  prepareImageOverlay,
  readImageInfo,
  renderTextOverlay,
  resolveFontFile,
} from "./images.js";

describe("media image tools", () => {
  let fixtures: MediaFixtures;

  beforeAll(async () => {
    fixtures = await ensureMediaFixtures();
  });

  it("reads image dimensions", async () => {
    await expect(readImageInfo(fixtures.photoPortrait)).resolves.toMatchObject({
      width: 480,
      height: 640,
      format: "jpeg",
    });
  });

  it("renders a transparent text overlay at the requested width", async () => {
    const overlay = await renderTextOverlay({
      text: "Hello & <world>",
      fontFile: await resolveFontFile(),
      widthPx: 160,
      opacity: 0.6,
    });
    const metadata = await sharp(overlay.png).metadata();

    expect(overlay.width).toBe(160);
    expect(metadata.hasAlpha).toBe(true);
    expect(metadata.width).toBe(160);
  });

  it("resizes a PNG overlay and applies opacity", async () => {
    const overlay = await prepareImageOverlay(fixtures.watermark, {
      widthPx: 100,
      opacity: 0.5,
    });

    expect(overlay.width).toBe(100);
    expect(overlay.height).toBe(40);
  });

  it("composites an overlay without changing the canvas", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tgap-image-test-"));
    const output = join(dir, "composite.jpg");
    const overlay = await prepareImageOverlay(fixtures.watermark, {
      widthPx: 100,
      opacity: 0.8,
    });

    const info = await compositeOverlay(fixtures.photo, output, overlay, { left: 20, top: 30 });

    expect(info).toMatchObject({ width: 640, height: 480 });
    expect(await readFile(output)).not.toEqual(await readFile(fixtures.photo));
  });

  it("fits an odd image into the exact canvas size", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tgap-image-test-"));
    const output = join(dir, "canvas.jpg");

    await fitIntoCanvas(fixtures.photoOdd, output, { width: 640, height: 480 });

    await expect(readImageInfo(output)).resolves.toMatchObject({ width: 640, height: 480 });
  });

  it("rejects when no font candidate exists", async () => {
    const error = await resolveFontFile(["/nope"]).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(MediaError);
    expect((error as MediaError).code).toBe("font_missing");
  });
});
