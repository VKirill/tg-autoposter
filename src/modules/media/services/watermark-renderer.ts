import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  compositeOverlay,
  MediaError,
  prepareImageOverlay,
  probe,
  readImageInfo,
  renderTextOverlay,
  resolveFontFile,
  runFfmpeg,
  type MediaFileLimits,
  type OverlayImage,
} from "../../../infrastructure/media/index.js";
import type { WatermarkSettings } from "../../templates/index.js";
import { margin, overlayPosition, overlayWidth, type Size } from "../models/watermark-geometry.js";

export interface RenderedMediaFile {
  readonly path: string;
  readonly mediaType: "photo" | "video" | "animation";
  readonly width: number;
  readonly height: number;
  readonly durationSec: number | null;
  readonly sizeBytes: number;
}

export interface RenderMediaInput {
  readonly inputPath: string;
  readonly outputDir: string;
  readonly index: number;
  readonly mediaType: "photo" | "video" | "animation";
  readonly settings: WatermarkSettings;
  readonly watermarkImagePath: string | null;
  readonly limits: MediaFileLimits;
  readonly logger: Logger;
}

async function overlayFor(
  base: Size,
  settings: WatermarkSettings,
  imagePath: string | null,
): Promise<OverlayImage> {
  const widthPx = overlayWidth(base, settings.scalePercent);
  const opacity = settings.opacityPercent / 100;
  if (settings.kind === "text") {
    return renderTextOverlay({
      text: settings.text ?? "",
      fontFile: await resolveFontFile(),
      widthPx,
      opacity,
    });
  }
  if (!imagePath) throw new MediaError("unsupported_media");
  return prepareImageOverlay(imagePath, { widthPx, opacity });
}

async function assertUploadSize(path: string, limits: MediaFileLimits): Promise<number> {
  const size = (await stat(path)).size;
  if (size > limits.uploadMaxBytes) throw new MediaError("upload_too_big", { sizeBytes: size });
  return size;
}

async function renderPhoto(
  inputPath: string,
  outputPath: string,
  settings: WatermarkSettings,
  imagePath: string | null,
): Promise<{ width: number; height: number }> {
  const base = await readImageInfo(inputPath);
  const overlay = await overlayFor(base, settings, imagePath);
  const at = overlayPosition(base, overlay, settings.position, margin(base));
  const out = await compositeOverlay(inputPath, outputPath, overlay, at);
  return { width: out.width, height: out.height };
}

/** Stamps an already generated link-preview JPEG in the same way as a photo. */
export async function stampPreviewImage(
  previewPath: string,
  outputPath: string,
  settings: WatermarkSettings,
  watermarkImagePath: string | null,
): Promise<void> {
  await renderPhoto(previewPath, outputPath, settings, watermarkImagePath);
}

/** Renders one downloaded photo/video/animation and returns output facts (never ids or text). */
export async function renderWatermarkMedia(input: RenderMediaInput): Promise<RenderedMediaFile> {
  if (input.mediaType === "photo") {
    const outputPath = join(input.outputDir, `wm-${input.index}.jpg`);
    const size = await renderPhoto(
      input.inputPath,
      outputPath,
      input.settings,
      input.watermarkImagePath,
    );
    return {
      path: outputPath,
      mediaType: "photo",
      ...size,
      durationSec: null,
      sizeBytes: await assertUploadSize(outputPath, input.limits),
    };
  }

  const source = await probe(input.inputPath, { logger: input.logger });
  if (!source.video) throw new MediaError("unsupported_media");
  const base = { width: source.video.width, height: source.video.height };
  const overlay = await overlayFor(base, input.settings, input.watermarkImagePath);
  const overlayPath = join(input.outputDir, `overlay-${input.index}.png`);
  await writeFile(overlayPath, overlay.png);
  const at = overlayPosition(base, overlay, input.settings.position, margin(base));
  const outputPath = join(input.outputDir, `wm-${input.index}.mp4`);
  const args = [
    "-i",
    input.inputPath,
    "-i",
    overlayPath,
    "-filter_complex",
    `[0:v][1:v]overlay=x=${at.left}:y=${at.top}:format=auto,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[v]`,
    "-map",
    "[v]",
    ...(input.mediaType === "animation" ? ["-an"] : ["-map", "0:a?"]),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    ...(input.mediaType === "animation" ? [] : ["-c:a", "copy"]),
    "-movflags",
    "+faststart",
    outputPath,
  ];
  const durationSec = source.durationSec ?? 60;
  const timeoutMs = Math.min(900_000, Math.max(60_000, durationSec * 4000));
  await runFfmpeg(args, { timeoutMs, logger: input.logger });
  const sizeBytes = await assertUploadSize(outputPath, input.limits);
  const rendered = await probe(outputPath, { logger: input.logger });
  if (!rendered.video) throw new MediaError("unsupported_media");
  return {
    path: outputPath,
    mediaType: input.mediaType,
    width: rendered.video.width,
    height: rendered.video.height,
    durationSec: rendered.durationSec === null ? null : Math.round(rendered.durationSec),
    sizeBytes,
  };
}
