import type { PostContentJson } from "../../posts/index.js";

export const SLIDE_SECONDS = 3;
export const CROSSFADE_SECONDS = 0.5;
export const SLIDESHOW_FPS = 30;
export const SLIDESHOW_LONG_SIDE = 1080;

export type SlideshowEligibility =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "not_album" | "not_photos" | "too_many" };

/** A slideshow source is an album of 2–10 photos. */
export function slideshowEligibility(content: PostContentJson): SlideshowEligibility {
  if (content.media.length < 2) return { ok: false, reason: "not_album" };
  if (content.media.some((item) => item.type !== "photo")) {
    return { ok: false, reason: "not_photos" };
  }
  if (content.media.length > 10) return { ok: false, reason: "too_many" };
  return { ok: true };
}

function evenFloor(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

/** Scales the longest side to 1080 px and rounds both canvas sides down to even numbers. */
export function canvasFor(first: { readonly width: number; readonly height: number }): {
  width: number;
  height: number;
} {
  const scale = SLIDESHOW_LONG_SIDE / Math.max(first.width, first.height);
  if (first.width >= first.height) {
    return { width: SLIDESHOW_LONG_SIDE, height: evenFloor(first.height * scale) };
  }
  return { width: evenFloor(first.width * scale), height: SLIDESHOW_LONG_SIDE };
}

export function slideshowDurationSec(count: number): number {
  return count * SLIDE_SECONDS - (count - 1) * CROSSFADE_SECONDS;
}

/** ffmpeg arguments for pre-sized JPEG frames; no shell string is involved. */
export function buildSlideshowArgs(
  frames: readonly string[],
  _canvas: { readonly width: number; readonly height: number },
  output: string,
): string[] {
  if (frames.length < 2) throw new Error("slideshow needs at least 2 frames");
  const args: string[] = [];
  for (const frame of frames) {
    args.push(
      "-loop",
      "1",
      "-t",
      String(SLIDE_SECONDS),
      "-framerate",
      String(SLIDESHOW_FPS),
      "-i",
      frame,
    );
  }

  const inputs = frames.map(
    (_, index) => `[${index}:v]fps=${SLIDESHOW_FPS},format=yuv420p,setsar=1,settb=AVTB[s${index}]`,
  );
  const transitions: string[] = [];
  for (let step = 1; step < frames.length; step += 1) {
    const source = step === 1 ? "[s0]" : `[x${step - 1}]`;
    const target = step === frames.length - 1 ? "[out]" : `[x${step}]`;
    const offset = (SLIDE_SECONDS - CROSSFADE_SECONDS) * step;
    transitions.push(
      `${source}[s${step}]xfade=transition=fade:duration=${CROSSFADE_SECONDS}:offset=${offset}${target}`,
    );
  }

  args.push(
    "-filter_complex",
    [...inputs, ...transitions].join(";"),
    "-map",
    "[out]",
    "-r",
    String(SLIDESHOW_FPS),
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
    output,
  );
  return args;
}
