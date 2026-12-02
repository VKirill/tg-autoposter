import { beforeAll, describe, expect, it } from "vitest";

import { ensureMediaFixtures, type MediaFixtures } from "../../../test/support/media-fixtures.js";
import { createLogger } from "../logger/index.js";
import { MediaError } from "./errors.js";
import { probe, runFfmpeg, spawnTool } from "./ffmpeg.js";

const logger = createLogger({ level: "silent", version: "test" });

describe("media ffmpeg tools", () => {
  let fixtures: MediaFixtures;

  beforeAll(async () => {
    fixtures = await ensureMediaFixtures();
  });

  it("probes video and audio streams", async () => {
    const media = await probe(fixtures.video, { logger });

    expect(media.video).toMatchObject({ codec: "h264", width: 320, height: 240, fps: 30 });
    expect(media.audio).not.toBeNull();
    expect(media.durationSec).not.toBeNull();
    expect(Math.abs((media.durationSec ?? 0) - 2)).toBeLessThanOrEqual(0.1);
  });

  it("maps an ffprobe timeout to ffprobe_failed", async () => {
    const error = await probe(fixtures.video, { logger, timeoutMs: 1 }).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(MediaError);
    expect((error as MediaError).code).toBe("ffprobe_failed");
  });

  it("maps an ffmpeg failure to ffmpeg_failed", async () => {
    const error = await runFfmpeg(
      [
        "-f",
        "lavfi",
        "-i",
        "testsrc2",
        "-vf",
        "no_such_filter",
        "-frames:v",
        "1",
        "-f",
        "null",
        "-",
      ],
      { timeoutMs: 5_000, logger },
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(MediaError);
    expect((error as MediaError).code).toBe("ffmpeg_failed");
  });

  it("kills a long encode at the timeout", async () => {
    const error = await runFfmpeg(
      [
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=1280x720:rate=60",
        "-t",
        "60",
        "-c:v",
        "libx264",
        "-preset",
        "veryslow",
        "-f",
        "null",
        "-",
      ],
      { timeoutMs: 200, logger },
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(MediaError);
    expect((error as MediaError).code).toBe("ffmpeg_timeout");
  });

  it("maps a missing binary to ffmpeg_missing", async () => {
    const error = await spawnTool("ffmpeg-does-not-exist", ["-version"], {
      timeoutMs: 1_000,
      logger,
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(MediaError);
    expect((error as MediaError).code).toBe("ffmpeg_missing");
  });
});
