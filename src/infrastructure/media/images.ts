import { existsSync } from "node:fs";
import { access } from "node:fs/promises";

import sharp from "sharp";

import { MediaError } from "./errors.js";

export interface ImageInfo {
  readonly width: number;
  readonly height: number;
  readonly format: string;
  readonly hasAlpha: boolean;
}

export interface OverlayImage {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
}

const FONTCONFIG_CANDIDATES = [
  "/opt/homebrew/etc/fonts/fonts.conf",
  "/usr/local/etc/fonts/fonts.conf",
] as const;

function configureMacFontconfig(): void {
  if (
    process.platform !== "darwin" ||
    process.env.FONTCONFIG_FILE !== undefined ||
    process.env.FONTCONFIG_PATH !== undefined
  ) {
    return;
  }
  const config = FONTCONFIG_CANDIDATES.find((candidate) => existsSync(candidate));
  if (config) process.env.FONTCONFIG_FILE = config;
}

export const DEFAULT_FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial.ttf",
] as const;

export async function readImageInfo(file: string): Promise<ImageInfo> {
  const metadata = await sharp(file).metadata();
  if (
    metadata.width === undefined ||
    metadata.height === undefined ||
    metadata.format === undefined
  ) {
    throw new MediaError("unsupported_media");
  }
  const rotated = (metadata.orientation ?? 1) >= 5;
  return {
    width: rotated ? metadata.height : metadata.width,
    height: rotated ? metadata.width : metadata.height,
    format: metadata.format,
    hasAlpha: metadata.hasAlpha === true,
  };
}

export async function resolveFontFile(
  candidates: readonly string[] = DEFAULT_FONT_CANDIDATES,
): Promise<string> {
  for (const candidate of candidates) {
    const readable = await access(candidate).then(
      () => true,
      () => false,
    );
    if (readable) return candidate;
  }
  throw new MediaError("font_missing");
}

function escapePango(text: string): string {
  const escapes: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  };
  return text.replace(/[&<>"']/gu, (char) => escapes[char] ?? char);
}

function textInput(
  text: string,
  foreground: string,
  fontFile: string,
  widthPx: number,
  height: number,
) {
  return {
    text: {
      text: `<span foreground="${foreground}">${escapePango(text)}</span>`,
      fontfile: fontFile,
      width: widthPx,
      height,
      rgba: true,
      wrap: "word-char" as const,
    },
  };
}

async function renderTextPng(
  text: string,
  foreground: string,
  fontFile: string,
  widthPx: number,
  height: number,
): Promise<Buffer> {
  return sharp(textInput(text, foreground, fontFile, widthPx, height))
    .png()
    .toBuffer();
}

export async function renderTextOverlay(options: {
  readonly text: string;
  readonly fontFile: string;
  readonly widthPx: number;
  readonly opacity: number;
}): Promise<OverlayImage> {
  configureMacFontconfig();
  const textHeight = Math.max(12, Math.round(options.widthPx / 4));
  const [shadow, white] = await Promise.all([
    renderTextPng(options.text, "black", options.fontFile, options.widthPx, textHeight),
    renderTextPng(options.text, "white", options.fontFile, options.widthPx, textHeight),
  ]);
  const offset = Math.max(1, Math.round(textHeight * 0.04));
  const height = textHeight + offset;
  const result = await sharp({
    create: {
      width: options.widthPx,
      height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      { input: shadow, left: offset, top: offset },
      { input: white, left: 0, top: 0 },
    ])
    .ensureAlpha()
    .linear([1, 1, 1, options.opacity], [0, 0, 0, 0])
    .png()
    .toBuffer({ resolveWithObject: true });

  return { png: result.data, width: options.widthPx, height };
}

export async function prepareImageOverlay(
  source: string | Buffer,
  options: { readonly widthPx: number; readonly opacity: number },
): Promise<OverlayImage> {
  const result = await sharp(source)
    .resize({ width: options.widthPx })
    .ensureAlpha()
    .linear([1, 1, 1, options.opacity], [0, 0, 0, 0])
    .png()
    .toBuffer({ resolveWithObject: true });
  return {
    png: result.data,
    width: result.info.width,
    height: result.info.height,
  };
}

export async function compositeOverlay(
  input: string,
  output: string,
  overlay: OverlayImage,
  at: { readonly left: number; readonly top: number },
): Promise<ImageInfo> {
  await sharp(input)
    .rotate()
    .composite([{ input: overlay.png, left: at.left, top: at.top }])
    .jpeg({ quality: 90 })
    .toFile(output);
  return readImageInfo(output);
}

export async function fitIntoCanvas(
  input: string,
  output: string,
  canvas: { readonly width: number; readonly height: number },
): Promise<void> {
  await sharp(input)
    .rotate()
    .resize(canvas.width, canvas.height, { fit: "contain", background: "#000000" })
    .jpeg({ quality: 92 })
    .toFile(output);
}
