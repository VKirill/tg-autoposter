import { spawn } from "node:child_process";

import type { Logger } from "../logger/index.js";
import { MediaError } from "./errors.js";

export interface ToolRunOptions {
  readonly timeoutMs: number;
  readonly logger: Logger;
  readonly signal?: AbortSignal;
}

export interface SpawnToolOptions extends ToolRunOptions {
  readonly captureStdout?: boolean;
  readonly stdoutLimitBytes?: number;
}

export interface ToolResult {
  readonly stdout: string;
  readonly stderrTail: string;
  readonly durationMs: number;
}

export interface MediaProbe {
  readonly formatName: string;
  readonly durationSec: number | null;
  readonly sizeBytes: number | null;
  readonly video: {
    readonly codec: string;
    readonly width: number;
    readonly height: number;
    readonly fps: number | null;
  } | null;
  readonly audio: { readonly codec: string } | null;
}

const STDERR_TAIL_CHARS = 4096;
const DEFAULT_STDOUT_LIMIT_BYTES = 1024 * 1024;
const FFmpegArgsPrefix = ["-hide_banner", "-nostdin", "-loglevel", "error", "-y"] as const;

class ToolProcessError extends MediaError {
  readonly stderrTail: string;
  readonly durationMs: number;

  constructor(
    code: "ffmpeg_missing" | "ffmpeg_failed" | "ffmpeg_timeout",
    details: Readonly<Record<string, number | string>>,
    stderrTail: string,
    durationMs: number,
    options?: ErrorOptions,
  ) {
    super(code, details, options);
    this.stderrTail = stderrTail;
    this.durationMs = durationMs;
  }
}

function spawnChild(bin: string, args: readonly string[], captureStdout: boolean) {
  return captureStdout
    ? spawn(bin, [...args], { stdio: ["ignore", "pipe", "pipe"] })
    : spawn(bin, [...args], { stdio: ["ignore", "ignore", "pipe"] });
}

export function spawnTool(
  bin: string,
  args: readonly string[],
  options: SpawnToolOptions,
): Promise<ToolResult> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const captureStdout = options.captureStdout ?? false;
    const stdoutLimitBytes = options.stdoutLimitBytes ?? DEFAULT_STDOUT_LIMIT_BYTES;
    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrTail = "";
    let killed = false;
    let settled = false;

    const child = spawnChild(bin, [...args], captureStdout);
    const durationMs = () => Date.now() - startedAt;
    const killChild = () => {
      killed = true;
      child.kill("SIGKILL");
    };
    const timeout = setTimeout(killChild, options.timeoutMs);
    const abort = () => killChild();

    if (options.signal?.aborted) {
      killChild();
    } else {
      options.signal?.addEventListener("abort", abort, { once: true });
    }

    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      finish();
    };

    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (!captureStdout) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = stdoutLimitBytes - stdoutBytes;
      if (remaining <= 0) return;
      stdoutChunks.push(buffer.subarray(0, Math.min(remaining, buffer.length)));
      stdoutBytes += buffer.length;
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stderrTail = `${stderrTail}${buffer.toString("utf8")}`.slice(-STDERR_TAIL_CHARS);
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      settle(() => {
        if (error.code === "ENOENT") {
          reject(
            new ToolProcessError("ffmpeg_missing", {}, stderrTail, durationMs(), {
              cause: error,
            }),
          );
          return;
        }
        reject(
          new ToolProcessError("ffmpeg_failed", { exitCode: -1 }, stderrTail, durationMs(), {
            cause: error,
          }),
        );
      });
    });

    child.on("close", (exitCode, signal) => {
      settle(() => {
        if (killed) {
          reject(
            new ToolProcessError(
              "ffmpeg_timeout",
              { timeoutMs: options.timeoutMs },
              stderrTail,
              durationMs(),
            ),
          );
          return;
        }
        if (exitCode === 0) {
          resolve({
            stdout: Buffer.concat(stdoutChunks).toString("utf8"),
            stderrTail,
            durationMs: durationMs(),
          });
          return;
        }
        reject(
          new ToolProcessError(
            "ffmpeg_failed",
            {
              exitCode: exitCode ?? -1,
              ...(signal ? { signal } : {}),
            },
            stderrTail,
            durationMs(),
          ),
        );
      });
    });
  });
}

function asLoggedToolError(error: unknown): MediaError & {
  stderrTail?: string;
  durationMs?: number;
} {
  if (error instanceof MediaError) return error;
  return new MediaError("ffmpeg_failed", {}, { cause: error });
}

export async function runFfmpeg(args: readonly string[], options: ToolRunOptions): Promise<void> {
  try {
    const result = await spawnTool("ffmpeg", [...FFmpegArgsPrefix, ...args], {
      ...options,
      captureStdout: false,
    });
    options.logger.debug({ durationMs: result.durationMs }, "ffmpeg run completed");
  } catch (error) {
    const failure = asLoggedToolError(error);
    const stderrTail = failure.stderrTail?.slice(-500);
    options.logger.warn(
      {
        code: failure.code,
        ...(typeof failure.details.exitCode === "number"
          ? { exitCode: failure.details.exitCode }
          : {}),
        durationMs: failure.durationMs ?? 0,
        ...(stderrTail ? { stderrTail } : {}),
      },
      "ffmpeg run failed",
    );
    throw failure;
  }
}

function numberOrNull(value: unknown): number | null {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function fpsOrNull(value: unknown): number | null {
  if (typeof value !== "string" || value === "" || value === "0/0") return null;
  const [numerator, denominator] = value.split("/").map(Number);
  if (numerator === undefined || !Number.isFinite(numerator)) return null;
  if (denominator === undefined) return numerator > 0 ? numerator : null;
  if (!Number.isFinite(denominator) || denominator === 0) return null;
  const fps = numerator / denominator;
  return Number.isFinite(fps) && fps > 0 ? fps : null;
}

function recordOrNull(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseProbe(json: string): MediaProbe {
  const parsed = JSON.parse(json) as Record<string, unknown>;
  const format = recordOrNull(parsed.format);
  const streams = Array.isArray(parsed.streams) ? parsed.streams.map(recordOrNull) : [];
  const videoStream = streams.find(
    (stream) => stream?.codec_type === "video" && typeof stream.width === "number",
  );
  const audioStream = streams.find((stream) => stream?.codec_type === "audio");

  return {
    formatName: typeof format?.format_name === "string" ? format.format_name : "unknown",
    durationSec: numberOrNull(format?.duration),
    sizeBytes: numberOrNull(format?.size),
    video:
      videoStream && typeof videoStream.width === "number" && typeof videoStream.height === "number"
        ? {
            codec: typeof videoStream.codec_name === "string" ? videoStream.codec_name : "unknown",
            width: videoStream.width,
            height: videoStream.height,
            fps: fpsOrNull(videoStream.avg_frame_rate ?? videoStream.r_frame_rate),
          }
        : null,
    audio: audioStream
      ? {
          codec: typeof audioStream.codec_name === "string" ? audioStream.codec_name : "unknown",
        }
      : null,
  };
}

export async function probe(
  file: string,
  options: { readonly timeoutMs?: number; readonly logger: Logger },
): Promise<MediaProbe> {
  let result: ToolResult;
  try {
    result = await spawnTool(
      "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
      {
        timeoutMs: options.timeoutMs ?? 15_000,
        logger: options.logger,
        captureStdout: true,
        stdoutLimitBytes: DEFAULT_STDOUT_LIMIT_BYTES,
      },
    );
  } catch (error) {
    if (
      error instanceof MediaError &&
      (error.code === "ffmpeg_failed" || error.code === "ffmpeg_timeout")
    ) {
      throw new MediaError("ffprobe_failed", error.details, { cause: error });
    }
    throw error;
  }

  try {
    const mediaProbe = parseProbe(result.stdout);
    options.logger.debug(
      { durationMs: result.durationMs, formatName: mediaProbe.formatName },
      "ffprobe completed",
    );
    return mediaProbe;
  } catch (error) {
    throw new MediaError("ffprobe_failed", {}, { cause: error });
  }
}

async function versionLine(bin: "ffmpeg" | "ffprobe", logger: Logger): Promise<string> {
  const result = await spawnTool(bin, ["-version"], {
    timeoutMs: 5_000,
    logger,
    captureStdout: true,
  });
  return result.stdout.split(/\r?\n/u)[0] ?? "";
}

export async function checkMediaTools(logger: Logger): Promise<{
  ffmpeg: string;
  ffprobe: string;
}> {
  try {
    const [ffmpeg, ffprobe] = await Promise.all([
      versionLine("ffmpeg", logger),
      versionLine("ffprobe", logger),
    ]);
    logger.info({ ffmpeg, ffprobe }, "media tools ready");
    return { ffmpeg, ffprobe };
  } catch (error) {
    logger.error(
      { code: error instanceof MediaError ? error.code : "ffmpeg_failed" },
      "media tools missing",
    );
    throw error;
  }
}
