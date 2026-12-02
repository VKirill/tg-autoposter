import { execFile } from "node:child_process";
import { mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import sharp from "sharp";

export interface MediaFixtures {
  readonly directory: string;
  readonly photo: string;
  readonly photoOdd: string;
  readonly photoPortrait: string;
  readonly video: string;
  readonly animation: string;
  readonly watermark: string;
  readonly watermarkPng: string;
}

const execFileAsync = promisify(execFile);
const FIXTURE_DIR = fileURLToPath(new URL("../fixtures/media/.generated/", import.meta.url));
const MAX_FIXTURE_BYTES = 50 * 1024;

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function checkSize(file: string): Promise<void> {
  const info = await stat(file);
  if (info.size >= MAX_FIXTURE_BYTES) {
    throw new Error(`media fixture is above 50 KB: ${info.size}`);
  }
}

async function generateFfmpeg(name: string, args: readonly string[]): Promise<void> {
  const target = join(FIXTURE_DIR, name);
  if (await exists(target)) return;
  const temporary = join(FIXTURE_DIR, `.${process.pid}-${name}`);
  await execFileAsync("ffmpeg", [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "error",
    "-y",
    ...args,
    temporary,
  ]);
  await rename(temporary, target);
}

async function generateSharpImage(
  name: string,
  input: { width: number; height: number; format: "jpeg" | "png"; alpha?: number },
): Promise<void> {
  const target = join(FIXTURE_DIR, name);
  if (await exists(target)) return;
  const temporary = join(FIXTURE_DIR, `.${process.pid}-${name}`);
  let image = sharp({
    create: {
      width: input.width,
      height: input.height,
      channels: 4,
      background: { r: 64, g: 96, b: 180, alpha: input.alpha ?? 1 },
    },
  });
  image = input.format === "jpeg" ? image.jpeg({ quality: 92 }) : image.png();
  await image.toFile(temporary);
  await rename(temporary, target);
}

async function generateWatermark(name: string): Promise<void> {
  const target = join(FIXTURE_DIR, name);
  if (await exists(target)) return;
  const temporary = join(FIXTURE_DIR, `.${process.pid}-${name}`);
  await sharp({
    create: {
      width: 200,
      height: 80,
      channels: 4,
      background: { r: 255, g: 0, b: 0, alpha: 0.6 },
    },
  })
    .png()
    .toFile(temporary);
  await rename(temporary, target);
}

async function generateMediaFixtures(): Promise<MediaFixtures> {
  await mkdir(FIXTURE_DIR, { recursive: true });
  await generateFfmpeg("photo.jpg", [
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=640x480",
    "-frames:v",
    "1",
  ]);
  await generateSharpImage("photo-odd.jpg", { width: 641, height: 481, format: "jpeg" });
  await generateFfmpeg("photo-portrait.jpg", [
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=480x640",
    "-frames:v",
    "1",
  ]);
  await generateFfmpeg("video.mp4", [
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x240:rate=30",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440",
    "-t",
    "2",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "42",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "24k",
    "-shortest",
  ]);
  await generateFfmpeg("animation.mp4", [
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x240:rate=30",
    "-t",
    "1",
    "-an",
    "-c:v",
    "libx264",
    "-crf",
    "40",
    "-pix_fmt",
    "yuv420p",
  ]);
  await generateWatermark("watermark.png");

  const fixtures: MediaFixtures = {
    directory: FIXTURE_DIR,
    photo: join(FIXTURE_DIR, "photo.jpg"),
    photoOdd: join(FIXTURE_DIR, "photo-odd.jpg"),
    photoPortrait: join(FIXTURE_DIR, "photo-portrait.jpg"),
    video: join(FIXTURE_DIR, "video.mp4"),
    animation: join(FIXTURE_DIR, "animation.mp4"),
    watermark: join(FIXTURE_DIR, "watermark.png"),
    watermarkPng: join(FIXTURE_DIR, "watermark.png"),
  };
  await Promise.all(
    [
      fixtures.photo,
      fixtures.photoOdd,
      fixtures.photoPortrait,
      fixtures.video,
      fixtures.animation,
      fixtures.watermark,
    ].map(checkSize),
  );
  return fixtures;
}

let cached: Promise<MediaFixtures> | undefined;

export function ensureMediaFixtures(): Promise<MediaFixtures> {
  cached ??= generateMediaFixtures();
  return cached;
}
